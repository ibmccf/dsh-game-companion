"""MERT-v1-95M 冻结编码器（契约 2.2 的 C 组）。

规矩（来自计划第 3 节）：
- 编码器冻结：只做前向，不训练、不微调；权重版本和 sha256 来自
  ml/music/weights.json，本地快照 + local_files_only，运行时不去 Hugging Face
  拉代码（远端代码可能变，那等于把模型行为交给自动更新）。
- 输入按权重要求：单声道 24 kHz，序列级零均值/单位方差归一化（和
  preprocessor_config.json 的 do_normalize 一致）。
- 输出是特征，不是标签：768 维（13 层隐状态在层与时间上取平均）。
- 缺权重、缺 torch/transformers、加载失败都返回 None 并记错误，绝不假装算过。

只要输入是「过去的一段音频」，没有未来帧：这个类不知道窗口从哪来。
"""

import hashlib
import json
import os
import threading
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
MANIFEST = os.path.join(ROOT, "ml", "music", "weights.json")
MODEL_RATE = 24000
NORMALIZE_EPS = 1e-7


def read_manifest(path=MANIFEST):
    """读权重清单；不存在时返回 None（调用方据此降级，不抛异常打断侧车）。"""
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def sha256_of(path, chunk=1 << 20):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            block = handle.read(chunk)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


class MertEncoder:
    """一个进程里只加载一次；调用方要串行调用 embed（内部有锁）。"""

    name = "mert_v1_95m"

    def __init__(self, manifest_path=MANIFEST, device="cpu", threads=None):
        self.manifest_path = manifest_path
        self.manifest = read_manifest(manifest_path)
        self.device = device or "cpu"
        self.threads = threads
        self.model = None
        self.processor = None
        self.error = ""
        self.model_hash = (self.manifest or {}).get("modelHash", "")
        self.revision = (self.manifest or {}).get("revision", "")
        self.snapshot_dir = (self.manifest or {}).get("snapshotDir", "")
        self.hidden_size = 0
        self.load_ms = 0
        self.infer_calls = 0
        self.infer_ms = []
        self.verified = False
        self._lock = threading.Lock()
        self._loaded = False

    # ---- 加载 ---------------------------------------------------------
    def manifest_problem(self):
        if not self.manifest:
            return "权重清单缺失：%s（先跑 ml/music/get_mert.py）" % self.manifest_path
        directory = self.manifest.get("snapshotDir") or ""
        if not directory or not os.path.isdir(directory):
            return "权重快照目录不存在：%s" % (directory or "<empty>")
        weights = os.path.join(directory, str(self.manifest.get("weights") or ""))
        if not os.path.exists(weights):
            return "权重文件不存在：%s" % weights
        expected = self.manifest.get("weightsBytes")
        if isinstance(expected, int) and os.path.getsize(weights) != expected:
            return "权重文件大小与清单不符：%d != %d" % (os.path.getsize(weights), expected)
        return ""

    def verify_weights(self):
        """按清单核对 sha256；只在显式调用时跑（377 MB 每次都要读一遍）。"""
        problem = self.manifest_problem()
        if problem:
            self.error = problem
            return False
        weights = os.path.join(self.snapshot_dir, str(self.manifest.get("weights") or ""))
        actual = "sha256:" + sha256_of(weights)
        self.verified = actual == self.model_hash
        if not self.verified:
            self.error = "权重 sha256 与清单不符：%s != %s" % (actual, self.model_hash)
        return self.verified

    def load(self):
        if self._loaded:
            return self.model is not None
        self._loaded = True
        problem = self.manifest_problem()
        if problem:
            self.error = problem
            return False
        try:
            import torch  # noqa: PLC0415 - 可选依赖，缺失要降级而不是崩
            from transformers import AutoModel, AutoProcessor  # noqa: PLC0415
        except Exception as error:  # noqa: BLE001
            self.error = "torch/transformers 不可用：%s" % str(error)[:200]
            return False
        started = time.time()
        try:
            if self.threads:
                torch.set_num_threads(int(self.threads))
            self.model = AutoModel.from_pretrained(self.snapshot_dir, local_files_only=True,
                                                   trust_remote_code=True)
            self.model.eval()
            self.processor = AutoProcessor.from_pretrained(self.snapshot_dir, local_files_only=True,
                                                           trust_remote_code=True)
        except Exception as error:  # noqa: BLE001
            self.model = None
            self.processor = None
            self.error = "MERT 加载失败：%s: %s" % (type(error).__name__, str(error)[:300])
            return False
        self.load_ms = int((time.time() - started) * 1000)
        self.hidden_size = int(getattr(self.model.config, "hidden_size", 0) or 0)
        return True

    def available(self):
        return self.model is not None

    # ---- 推理 ---------------------------------------------------------
    def embed(self, samples, sr=MODEL_RATE):
        """单声道波形 -> (768,) float32；失败返回 None。"""
        if self.model is None:
            return None
        data = np.asarray(samples, dtype=np.float32).reshape(-1)
        if sr != MODEL_RATE:
            raise ValueError("MERT expects %d Hz input, got %d" % (MODEL_RATE, sr))
        if data.size < MODEL_RATE // 10:  # 少于 100 ms 不值得编码
            return None
        # 和 Wav2Vec2FeatureExtractor(do_normalize=True) 同一口径。
        data = (data - float(data.mean())) / float(np.sqrt(float(data.var()) + NORMALIZE_EPS))
        import torch  # noqa: PLC0415 - 已经加载过才会走到这里
        started = time.time()
        with self._lock, torch.inference_mode():
            tensor = torch.from_numpy(np.ascontiguousarray(data)).unsqueeze(0)
            try:
                output = self.model(tensor, output_hidden_states=True)
            except Exception as error:  # noqa: BLE001
                self.error = "MERT 前向失败：%s: %s" % (type(error).__name__, str(error)[:300])
                return None
            hidden = getattr(output, "hidden_states", None)
            if hidden:
                stacked = torch.stack([layer.float() for layer in hidden], dim=0)
                vector = stacked.mean(dim=(0, 2))[0]
            elif getattr(output, "last_hidden_state", None) is not None:
                vector = output.last_hidden_state.float().mean(dim=1)[0]
            else:
                self.error = "MERT 输出既没有 hidden_states 也没有 last_hidden_state"
                return None
            result = vector.detach().cpu().numpy().astype(np.float32)
        elapsed = time.time() - started
        self.infer_calls += 1
        self.infer_ms.append(int(elapsed * 1000))
        if len(self.infer_ms) > 200:
            del self.infer_ms[:-200]
        return result

    def status(self):
        recent = self.infer_ms[-20:]
        return {
            "engine": self.name,
            "ready": self.available(),
            "error": self.error,
            "modelHash": self.model_hash or None,
            "revision": self.revision or None,
            "snapshotDir": self.snapshot_dir or None,
            "verified": self.verified,
            "hiddenSize": self.hidden_size,
            "loadMs": self.load_ms,
            "calls": self.infer_calls,
            "lastMs": recent[-1] if recent else None,
            "p50Ms": int(np.median(recent)) if recent else None,
        }
