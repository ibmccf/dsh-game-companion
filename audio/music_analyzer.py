"""一窗音频 -> 音乐支路的结论字典（契约 2.2 的 probe 模式与校准头模式）。

三条硬规则，写在这里而不是靠调用方自觉：
1. 没有训练标签就只能 probe：标签集是空数组，scores 是空对象，只有 musicPresent
   和特征摘要；health 里 labelsCalibrated 必须为 false。
2. 没有音乐不报曲风：musicPresent 低于阈值时 decided 一律 "none"，即便将来接上
   校准头也一样——拒绝判比乱猜便宜。
3. musicPresent 要写明来源：probe 模式用的是启发式（music_features.music_presence），
   它是 0..1 的可解释分数，不是校准概率；来源字段一起进事件与 health。

MERT 只提供特征，不提供标签；标签只能来自训练过的线性头。这就是计划里
「MERT 输出特征，不输出中文」那句话的代码形态。
"""

import json

import numpy as np

from music_features import (
    MODEL_RATE,
    PRESENT_THRESHOLD,
    SAMPLE_RATE,
    baseline_features,
    feature_summary,
    music_presence,
    resample,
    to_mono,
)

PROBE_MODE = "probe"
HEAD_MODE = "head"
DEFAULT_LABEL_FLOOR = 0.5
LABEL_MAP_REV = 1


class LinearHead:
    """轻量多标签线性头：只有标注数据训出来的权重才允许被加载。

    文件格式（ml/music 的评测脚本会写这个）：
      {"kind":"music-linear-head","version":1,"feature":"mert|baseline",
       "labels":["..."],"dim":768,"weights":[[...]],"bias":[...],"trainedOn":{...}}
    """

    kind = "music-linear-head"

    def __init__(self, labels, weights, bias, feature="mert", version=1, trained_on=None):
        self.labels = [str(label) for label in labels]
        self.weights = np.asarray(weights, dtype=np.float32)
        self.bias = np.asarray(bias, dtype=np.float32)
        self.feature = str(feature or "mert")
        self.version = int(version or 1)
        self.trained_on = trained_on or {}
        if self.weights.shape != (len(self.labels), self.weights.shape[1] if self.weights.ndim == 2 else -1):
            raise ValueError("线性头权重形状与标签数不符")
        if self.bias.shape != (len(self.labels),):
            raise ValueError("线性头偏置长度与标签数不符")

    @classmethod
    def load(cls, path):
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        if not isinstance(data, dict) or data.get("kind") != cls.kind:
            raise ValueError("不是音乐线性头文件：%s" % path)
        return cls(data.get("labels") or [], data.get("weights"), data.get("bias"),
                   feature=data.get("feature", "mert"), version=data.get("version", 1),
                   trained_on=data.get("trainedOn"))

    def predict(self, vector):
        data = np.asarray(vector, dtype=np.float32).reshape(-1)
        if data.size != self.weights.shape[1]:
            raise ValueError("特征维度 %d 与线性头 %d 不符" % (data.size, self.weights.shape[1]))
        logits = self.weights @ data + self.bias
        scores = 1.0 / (1.0 + np.exp(-np.clip(logits, -30.0, 30.0)))
        return {label: round(float(score), 4) for label, score in zip(self.labels, scores)}

    def summary(self):
        return {"labels": self.labels, "feature": self.feature, "version": self.version,
                "dim": int(self.weights.shape[1]), "trainedOn": self.trained_on}


class MusicAnalyzer:
    """把一个 5 秒窗变成事件字段；模型/权重可缺，缺了就降级而不是抛异常。"""

    def __init__(self, encoder=None, head=None, present_threshold=None, label_floor=None,
                 model_name="mert_v1_95m"):
        self.encoder = encoder
        self.head = head
        self.present_threshold = float(PRESENT_THRESHOLD if present_threshold is None else present_threshold)
        self.label_floor = float(DEFAULT_LABEL_FLOOR if label_floor is None else label_floor)
        self.model_name = str(model_name or "mert_v1_95m")
        self.calls = 0

    # ---- 模型状态 -----------------------------------------------------
    def ensure_model(self):
        if self.encoder is None:
            return False
        if hasattr(self.encoder, "load") and not getattr(self.encoder, "available", lambda: False)():
            return bool(self.encoder.load())
        return bool(self.encoder.available())

    def model_status(self):
        if self.encoder is None:
            return {"engine": "none", "ready": False, "error": "未配置编码器"}
        status = self.encoder.status() if hasattr(self.encoder, "status") else {}
        return dict(status)

    def model_ready(self):
        return bool(self.encoder is not None and getattr(self.encoder, "available", lambda: False)())

    @property
    def model_hash(self):
        """权重哈希来自清单/编码器；没有模型时为 None，不编一个假值。"""
        if self.encoder is None:
            return None
        return getattr(self.encoder, "model_hash", None) or None

    def labels_calibrated(self):
        return self.head is not None and bool(self.head.labels)

    # ---- 单窗推理 -----------------------------------------------------
    def analyze(self, window, rate=SAMPLE_RATE):
        self.calls += 1
        data = np.asarray(window)
        if data.ndim == 1:
            data = data.reshape(-1, 1)
        mono_native = to_mono(data)
        mono = resample(mono_native, rate, MODEL_RATE) if rate != MODEL_RATE else mono_native
        presence, detail = music_presence(mono, sr=MODEL_RATE)
        baseline, _names = baseline_features(mono, sr=MODEL_RATE)
        embedding = None
        if self.model_ready():
            try:
                embedding = self.encoder.embed(mono, sr=MODEL_RATE)
            except Exception as error:  # noqa: BLE001 - 一窗失败不能打断整条支路
                detail = dict(detail, encoderError=str(error)[:200])
                embedding = None
        present = bool(presence >= self.present_threshold)
        scores = {}
        labels = []
        if self.head is not None and self.head.labels:
            vector = embedding if self.head.feature == "mert" else baseline
            if vector is not None:
                try:
                    scores = self.head.predict(vector)
                except Exception:  # noqa: BLE001 - 维度不符就当没有分数
                    scores = {}
            if scores:
                label, score = max(scores.items(), key=lambda item: item[1])
                if present and score >= self.label_floor:
                    decided = "%s(%.2f)" % (label, score)
                    labels = [label]
                else:
                    decided = "none"
            else:
                decided = "none"
        else:
            # probe 模式：只有「有没有音乐」，没有任何曲风断言。
            decided = "music" if present else "none"
        mode = HEAD_MODE if self.head is not None and self.head.labels else PROBE_MODE
        result = {
            "mode": mode,
            "model": self.model_name,
            "modelReady": self.model_ready(),
            "modelHash": (getattr(self.encoder, "model_hash", "") or None) if self.encoder is not None else None,
            "labelMapRev": LABEL_MAP_REV,
            "labelsCalibrated": mode == HEAD_MODE,
            "labels": labels,
            "scores": scores,
            "musicPresent": round(float(presence), 3),
            "musicPresentSource": "heuristic:tonal-sustain",
            "presentThreshold": round(self.present_threshold, 3),
            "decided": decided,
            "features": {
                "baseline": feature_summary(baseline),
                "mert": feature_summary(embedding) if embedding is not None else None,
            },
        }
        return result
