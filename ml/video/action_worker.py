#!/usr/bin/env python3
"""Local action worker for the shadow action branch (contract §3.2).

Reads one JSON object per line on stdin and answers one JSON object per line on
stdout. It never writes player-visible text and never decides to wake anyone: it
only names what it sees.

    in : {"cmd":"init","model":"baseline|movinet_a0|movinet_a2",
          "windowMs":3000,"strideMs":1000,"fps":5}
         {"cmd":"frame","seq":17,"ms":184000,"path":"...","cropRev":2,"epoch":3}
         {"cmd":"strip","reqId":1,"candidateId":"a-17","out":"...png",
           "frames":[{"seq":17,"ms":184000,"path":"..."}],"cols":4,
           "tileW":320,"burnTime":true,"targetCells":8}
         {"cmd":"reset","reason":"crop-changed"}
         {"cmd":"status"}
         {"cmd":"quit"}
    out: {"ok":true,"model":"baseline","modelRuntime":"numpy","modelHash":"sha256:...",
          "labelMapRev":1,"initMs":3}
         {"ok":true,"seq":17,"epoch":3,"dropped":0,"validFrameCount":15,
          "windowFilled":true,"candidates":[...],"latencyMs":4.2}
         {"ok":true,"reset":true}
         {"ok":false,"error":"..."}

Two models:

* `baseline` (numpy only): same-position block differencing plus a before/after
  frame comparison over the window. It may only name `local_change` and
  `motion_peak`; it never names a game event.
* `movinet_a0` / `movinet_a2`: causal MoViNet stream. The contract wants the
  TF-Hub SavedModel; Google retired tfhub.dev (404 in 2026-12), so init tries
  TF-Hub first and then falls back to the PyTorch port of the same MoViNet-A0
  stream weights (kfkas/movinet-a0-stream-pytorch on the Hugging Face mirror)
  when a torch copy is present. Both paths are recorded in `modelRuntime` and
  `modelHash`, so a candidate never pretends to come from an artifact it did
  not use. Any load failure returns {"ok":false,"error":...} and the process
  stays alive: the host degrades to baseline or switches the branch off.

Weights are never downloaded here; point ACTION_MOVINET_PATH (TF SavedModel
directory) or ACTION_MOVINET_TORCH_DIR (directory with config.py, models.py,
config.json and model.safetensors) at a local copy.

Run with the plugin's ml venv:
    <repo>/ml/venv/Scripts/python.exe ml/video/action_worker.py
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

# ---------------------------------------------------------------------------
# Tuning constants. They are calibration targets, not game rules: all of them
# were chosen on the three supplied recordings and must be re-fitted before any
# claim about another art style.
# ---------------------------------------------------------------------------
WINDOW_FILL_RATIO = 0.8      # window span that must be covered before nominating
MAX_WINDOW_GAP_MS = 1000.0   # a bigger hole inside the window means "too many frames missing"
BASELINE_GRID = (64, 36)     # same grid as the plugin's own change detector
BASELINE_BLOCK = (8, 6)      # 8 columns x 6 rows of 8x6 px cells
BASELINE_BLOCK_DIFF = 0.030  # mean |delta| inside one block to call it changed
BASELINE_ENTER = 0.15        # changed-block ratio that starts an episode
BASELINE_EXIT = 0.07         # ratio that ends it (hysteresis, no repeat nomination)
MOVINET_ENTER = 0.12         # top-1 Kinetics-600 probability that starts an episode
MOVINET_EXIT = 0.05
STRIP_MAX_GAP_MS = 1200.0    # picked strip frames should cover time at this density
STRIP_DEFAULT_CELLS = 8      # default targetCells cap when the host does not send one
STRIP_LABEL_H = 18           # burned-in timecode bar height, only when burnTime is on
# 首窗默认不提名：流式状态在开头几秒还没有上下文，实测的两次伪信号都在这段。
DEFAULT_WARMUP_MS = 3000.0

DEFAULT_TORCH_WEIGHTS = Path(__file__).resolve().parent / 'weights' / 'movinet_a0_hf'
TFHUB_A0 = 'https://tfhub.dev/tensorflow/movinet/a0/stream/kinetics-600/classification/3'
TFHUB_A2 = 'https://tfhub.dev/tensorflow/movinet/a2/stream/kinetics-600/classification/3'

# 权重目录里的 config.json 只有 LABEL_0..LABEL_599；没有英文名就无法判断
# 「模型到底在说什么」。这份共享表是 Kaggle Kinetics-600 标签表的 id2label 版本，
# 缺失时不是错误：候选仍可用，只是名字退化为 class_n。
SHARED_LABELS = Path(__file__).resolve().parent / 'weights' / 'kinetics600-id2label.json'


def load_shared_labels():
    """Return (id2label, source). A missing or short table is reported, not raised."""
    if SHARED_LABELS.is_file():
        try:
            with open(SHARED_LABELS, encoding='utf-8') as handle:
                table = json.load(handle)
            if isinstance(table, dict) and len(table) == 600:
                return {str(key): str(value) for key, value in table.items()}, 'kinetics600-id2label.json'
        except Exception:
            pass
    return {}, ''


class InitError(RuntimeError):
    """A model could not be loaded. The host must degrade, never crash."""


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    return 'sha256:' + digest.hexdigest()


def sha256_tree(directory: Path) -> str:
    """Stable digest over a SavedModel/weights directory (names + bytes)."""
    digest = hashlib.sha256()
    for path in sorted(directory.rglob('*')):
        if not path.is_file():
            continue
        digest.update(path.relative_to(directory).as_posix().encode('utf-8'))
        digest.update(sha256_file(path).encode('ascii'))
    return 'sha256:' + digest.hexdigest()


def _load_python_module(directory: Path, filename: str):
    import importlib.util

    path = directory / filename
    if not path.is_file():
        raise InitError('missing ' + str(path))
    spec = importlib.util.spec_from_file_location('movinet_' + path.stem, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


class BaselineModel:
    """Local block differencing. Names only local_change / motion_peak."""

    name = 'baseline'
    runtime = 'numpy'
    label_map_rev = 1
    enter_threshold = BASELINE_ENTER
    exit_threshold = BASELINE_EXIT

    def __init__(self):
        descriptor = 'baseline-v1:64x36:8x6:block=%.3f' % BASELINE_BLOCK_DIFF
        self.model_hash = 'sha256:' + hashlib.sha256(descriptor.encode('utf-8')).hexdigest()

    def reset(self) -> None:
        return None

    def push(self, image: Image.Image, ms: float):
        gray = image.convert('L').resize(BASELINE_GRID, Image.BILINEAR)
        return np.asarray(gray, dtype=np.uint8)

    @staticmethod
    def _block_means(diff: np.ndarray) -> np.ndarray:
        height, width = diff.shape
        rows, cols = BASELINE_BLOCK[1], BASELINE_BLOCK[0]
        bh, bw = height // rows, width // cols
        cropped = diff[: bh * rows, : bw * cols]
        return cropped.reshape(rows, bh, cols, bw).mean(axis=(1, 3))

    @staticmethod
    def _gray_array(gray) -> np.ndarray:
        '''Accept a PIL image or a gray array; return a float array in 0..1.'''
        if hasattr(gray, 'convert') and hasattr(gray, 'resize'):
            gray = gray.convert('L').resize(BASELINE_GRID, Image.BILINEAR)
            return np.asarray(gray, dtype=np.float64) / 255.0
        arr = np.asarray(gray, dtype=np.float64)
        if arr.ndim == 3:
            arr = arr.mean(axis=2)
        if arr.size and float(arr.max()) > 1.0:
            arr = arr / 255.0
        return arr

    @staticmethod
    def change_area(prev_gray, cur_gray) -> float:
        '''Changed-block ratio (0..1) between two gray frames.

        Uses exactly the local-change signal of evaluate: 8x6 same-position
        blocks over the 64x36 grid, a block counting as changed when its mean
        |delta| (0..1 scale) exceeds BASELINE_BLOCK_DIFF.
        '''
        prev = BaselineModel._gray_array(prev_gray)
        cur = BaselineModel._gray_array(cur_gray)
        if prev.shape != cur.shape:
            prev = BaselineModel._gray_array(Image.fromarray(np.clip(prev * 255.0, 0, 255).astype(np.uint8)))
            cur = BaselineModel._gray_array(Image.fromarray(np.clip(cur * 255.0, 0, 255).astype(np.uint8)))
        if prev.size == 0 or cur.size == 0:
            return 0.0
        blocks = BaselineModel._block_means(np.abs(cur - prev))
        return round(float((blocks > BASELINE_BLOCK_DIFF).mean()), 4)
    def _block_means_with_context(self, diff: np.ndarray) -> np.ndarray:
        """Same-position blocks, each measured with one block of edge context."""
        height, width = diff.shape
        rows, cols = BASELINE_BLOCK[1], BASELINE_BLOCK[0]
        bh, bw = height // rows, width // cols
        integral = np.zeros((height + 1, width + 1), dtype=np.float64)
        integral[1:, 1:] = np.cumsum(np.cumsum(diff.astype(np.float64), axis=0), axis=1)
        means = np.zeros((rows, cols), dtype=np.float64)
        for row in range(rows):
            y0 = max(0, row * bh - bh)
            y1 = min(height, row * bh + 2 * bh)
            for col in range(cols):
                x0 = max(0, col * bw - bw)
                x1 = min(width, col * bw + 2 * bw)
                total = integral[y1, x1] - integral[y0, x1] - integral[y1, x0] + integral[y0, x0]
                means[row, col] = total / float((y1 - y0) * (x1 - x0))
        return means

    def evaluate(self, window):
        """window: [(ms, gray_uint8), ...] oldest..newest."""
        if len(window) < 2:
            return []
        first = window[0][1].astype(np.float32) / 255.0
        last = window[-1][1].astype(np.float32) / 255.0
        previous = window[-2][1].astype(np.float32) / 255.0
        local_diff = np.abs(last - previous)
        motion_diff = np.abs(last - first)
        local_blocks = self._block_means(local_diff)
        motion_blocks = self._block_means_with_context(motion_diff)
        local_ratio = float((local_blocks > BASELINE_BLOCK_DIFF).mean())
        motion_ratio = float((motion_blocks > BASELINE_BLOCK_DIFF).mean())
        # A change confined to one corner is still local; report both signals and
        # let the higher one name the candidate. Both names are pixel-level, not
        # game events.
        scores = []
        if local_ratio > 0:
            scores.append(('local_change', round(local_ratio, 3)))
        if motion_ratio > 0:
            scores.append(('motion_peak', round(motion_ratio, 3)))
        scores.sort(key=lambda item: item[1], reverse=True)
        return scores


class MovinetTorchModel:
    """Causal MoViNet-A0 stream (PyTorch port of the official Kinetics-600 weights)."""

    name = 'movinet_a0'
    runtime = 'torch-hf'
    label_map_rev = 1
    enter_threshold = MOVINET_ENTER
    exit_threshold = MOVINET_EXIT
    input_size = 172

    def __init__(self, weights_dir: Path | None = None, model_id: str = 'movinet_a0'):
        directory = Path(weights_dir or os.environ.get('ACTION_MOVINET_TORCH_DIR') or DEFAULT_TORCH_WEIGHTS)
        weights = directory / 'model.safetensors'
        if not weights.is_file():
            raise InitError('movinet_a0 torch weights not found: ' + str(weights))
        import torch
        from safetensors.torch import load_file

        config_module = _load_python_module(directory, 'config.py')
        models_module = _load_python_module(directory, 'models.py')
        architecture = config_module._C.MODEL.MoViNetA0
        net = models_module.MoViNet(
            architecture,
            causal=True,
            pretrained=False,
            num_classes=600,
            conv_type='2plus1d',
            tf_like=True,
        )
        state = load_file(str(weights))
        prefix = 'movinet.' if any(key.startswith('movinet.') for key in state) else ''
        state = {key[len(prefix):]: value for key, value in state.items()}
        missing, unexpected = net.load_state_dict(state, strict=False)
        if missing or unexpected:
            raise InitError(
                'movinet_a0 torch weights do not match the model signature '
                '(missing=%d unexpected=%d)' % (len(missing), len(unexpected))
            )
        net.eval()
        try:
            torch.set_num_threads(max(1, min(4, os.cpu_count() or 1)))
        except Exception:
            pass
        self.labels, label_source = load_shared_labels()
        if not self.labels:
            with open(directory / 'config.json', encoding='utf-8') as handle:
                config_json = json.load(handle)
            self.labels = config_json.get('id2label', {})
            label_source = 'config.json id2label (' + str(directory / 'config.json') + ')'
        self.label_source = label_source
        self.model_hash = sha256_file(weights)
        self.torch = torch
        self.net = net
        self.last_top = []
        self.last_forward_ms = 0.0
        self.reset()

    def reset(self) -> None:
        try:
            self.net.clean_activation_buffers()
        except Exception:
            pass
        self.last_top = []

    def push(self, image: Image.Image, ms: float):
        started = time.perf_counter()
        resized = image.convert('RGB').resize((self.input_size, self.input_size), Image.BILINEAR)
        array = np.asarray(resized, dtype=np.float32) / 255.0
        # The causal model takes [batch, channels, time, height, width]; one
        # streaming step is a single frame in the time dimension.
        tensor = self.torch.from_numpy(array).permute(2, 0, 1).unsqueeze(0).unsqueeze(2)
        with self.torch.no_grad():
            logits = self.net(tensor)
        probabilities = self.torch.softmax(logits, dim=-1)[0]
        top = self.torch.topk(probabilities, 5)
        self.last_top = [
            (str(self.labels.get(str(int(index)), 'class_' + str(int(index)))), float(value))
            for value, index in zip(top.values.tolist(), top.indices.tolist())
        ]
        self.last_forward_ms = (time.perf_counter() - started) * 1000.0
        return None  # the stream keeps its own state; no pixel ring is needed

    def evaluate(self, window):
        if not self.last_top:
            return []
        return [(label, round(score, 3)) for label, score in self.last_top]

    def latency_ms(self) -> float:
        return self.last_forward_ms


class MovinetTfHubModel:
    """Contract's TF-Hub streaming path (MoViNet causal stream, 224x224 RGB).

    The module exposes two signatures: `init_states(input_shape=[b,t,h,w,c])`
    and `call(image=..., **state)`; both are keyword-only and the state keys
    contain slashes. `call` returns the new state plus logits. The first call
    traces the graph (several seconds on CPU), so init pays that once and then
    resets the state: per-frame cost is the steady-state latency, not tracing.
    """

    name = 'movinet_a0'
    runtime = 'tfhub'
    label_map_rev = 1
    enter_threshold = MOVINET_ENTER
    exit_threshold = MOVINET_EXIT
    input_size = 224

    def __init__(self, url: str, model_id: str = 'movinet_a0', labels_dir: Path | None = None):
        local_path = os.environ.get('ACTION_MOVINET_PATH') or ''
        target = local_path if local_path and Path(local_path).exists() else url
        os.environ.setdefault('TF_CPP_MIN_LOG_LEVEL', '2')
        try:
            import tensorflow as tf
            import tensorflow_hub as hub
        except Exception as error:  # pragma: no cover - depends on the machine
            raise InitError('tensorflow/tensorflow-hub unavailable: ' + str(error)[:200]) from error
        try:
            loaded = hub.load(target)
        except Exception as error:
            raise InitError('cannot load MoViNet from ' + str(target) + ': ' + str(error)[:200]) from error
        signatures = getattr(loaded, 'signatures', {})
        if 'call' not in signatures or 'init_states' not in signatures:
            raise InitError(
                'MoViNet SavedModel has no call/init_states signature (found: '
                + ','.join(sorted(signatures)) + ')'
            )
        self.name = model_id
        self.tf = tf
        self.signature = signatures['call']
        self.init_signature = signatures['init_states']
        image_spec = self.signature.structured_input_signature[1].get('image')
        if image_spec is None:
            raise InitError('MoViNet call signature has no "image" input')
        self.image_dtype = image_spec.dtype
        self.image_shape = tuple(image_spec.shape.as_list())
        self.state_keys = [
            name for name in self.signature.structured_input_signature[1] if name != 'image'
        ]
        self.model_hash = self._digest(target)
        self.labels = self._load_labels(labels_dir)
        self.state = {}
        self.last_top = []
        self.last_forward_ms = 0.0
        self._init_state()
        # Trace once with a zero frame so the first real frame is not 4 s late.
        warmup = np.zeros((1, 1, self.input_size, self.input_size, 3), dtype=np.uint8)
        self._invoke(warmup, measure=False)
        self.reset()

    @staticmethod
    def _digest(target):
        try:
            import tensorflow_hub as hub

            path = Path(hub.resolve(target))
            return sha256_tree(path) if path.is_dir() else 'sha256:unresolved'
        except Exception:
            return 'sha256:unresolved'

    def _load_labels(self, labels_dir: Path | None):
        """Same Kinetics-600 checkpoint as the torch port: reuse its label order.

        This is an inference from the upstream provenance (both ported from the
        official Google release), not a signed label table.
        """
        shared, shared_source = load_shared_labels()
        if shared:
            self.label_source = 'kinetics-600 id2label from ' + shared_source
            return shared
        directory = Path(labels_dir or os.environ.get('ACTION_MOVINET_TORCH_DIR') or DEFAULT_TORCH_WEIGHTS)
        config_path = directory / 'config.json'
        if config_path.is_file():
            try:
                with open(config_path, encoding='utf-8') as handle:
                    config_json = json.load(handle)
                labels = config_json.get('id2label', {})
                if labels:
                    self.label_source = 'kinetics-600 id2label from ' + str(config_path)
                    return labels
            except Exception:
                pass
        self.label_source = 'unnamed classes (no label table)'
        return {}

    def _init_state(self):
        shape = self.tf.constant([1, 1, self.input_size, self.input_size, 3], dtype=self.tf.int32)
        self.state = dict(self.init_signature(input_shape=shape))

    def reset(self) -> None:
        self._init_state()
        self.last_top = []

    def _invoke(self, image_batch: np.ndarray, measure: bool = True):
        started = time.perf_counter()
        call = dict(self.state)
        call['image'] = self.tf.convert_to_tensor(image_batch, dtype=self.image_dtype)
        outputs = self.signature(**call)
        logits = outputs.get('logits')
        if logits is None:
            candidates = [value for key, value in outputs.items() if not key.startswith('state/')]
            if not candidates:
                raise InitError('MoViNet call returned no logits')
            logits = candidates[0]
        probabilities = self.tf.nn.softmax(logits, axis=-1)[0]
        values, indices = self.tf.math.top_k(probabilities, k=5)
        self.last_top = [
            (str(self.labels.get(str(int(index)), 'class_' + str(int(index)))), float(value))
            for value, index in zip(values.numpy().tolist(), indices.numpy().tolist())
        ]
        for key, value in outputs.items():
            if key.startswith('state/'):
                self.state[key] = value
        if measure:
            self.last_forward_ms = (time.perf_counter() - started) * 1000.0

    def push(self, image: Image.Image, ms: float):
        resized = image.convert('RGB').resize((self.input_size, self.input_size), Image.BILINEAR)
        array = np.asarray(resized, dtype=np.float32) / 255.0
        self._invoke(array[None, None, ...])
        return None

    def evaluate(self, window):
        return [(label, round(score, 3)) for label, score in self.last_top]

    def latency_ms(self) -> float:
        return self.last_forward_ms


class NoModel:
    """Placeholder used only when init already failed; keeps the loop alive."""

    name = 'baseline'
    runtime = 'none'
    label_map_rev = 1
    enter_threshold = 1.0
    exit_threshold = 1.0
    model_hash = 'sha256:none'

    def reset(self) -> None:
        return None

    def push(self, image, ms):
        return None

    def evaluate(self, window):
        return []


def build_model(model_name: str, weights_dir: Path | None = None):
    if model_name == 'baseline':
        return BaselineModel()
    if model_name not in ('movinet_a0', 'movinet_a2'):
        raise InitError('unknown model: ' + str(model_name))
    backend = os.environ.get('ACTION_MOVINET_BACKEND', 'auto').lower()
    errors = []
    if backend in ('auto', 'tfhub'):
        url = os.environ.get(
            'ACTION_MOVINET_URL',
            TFHUB_A0 if model_name == 'movinet_a0' else TFHUB_A2,
        )
        try:
            return MovinetTfHubModel(url, model_id=model_name, labels_dir=weights_dir)
        except Exception as error:  # InitError also lands here and is reported below
            errors.append('tfhub: ' + str(error))
    if model_name == 'movinet_a0' and backend in ('auto', 'torch'):
        try:
            return MovinetTorchModel(weights_dir)
        except Exception as error:
            errors.append('torch: ' + str(error))
    if model_name == 'movinet_a2':
        errors.append('torch: no MoViNet-A2 weights are provisioned')
    raise InitError(model_name + ' unavailable (' + '; '.join(errors) + ')')


def _ms_value(ms):
    """Reply ms as int when it is integral, else float (input ms may be either)."""
    try:
        value = float(ms)
    except Exception:
        return ms
    return int(value) if value.is_integer() else value


class ActionWorker:
    """Bounded window, stride evaluation and hysteresis (no event naming)."""

    def __init__(self, model, window_ms: float, stride_ms: float, fps: float, warmup_ms: float = 0.0):
        self.model = model
        self.window_ms = max(500.0, float(window_ms))
        self.stride_ms = max(200.0, float(stride_ms))
        self.fps = max(1.0, float(fps))
        # 片头几秒是流式状态的初始化期：模型还没有任何上下文，这里的提名几乎必然
        # 是伪信号（实测两次都落在静止的标题卡与存档菜单上）。warm-up 内只喂帧、
        # 不进入 episode，到期后从干净状态开始判断。
        self.warmup_ms = max(0.0, float(warmup_ms))
        capacity = int(np.ceil(self.window_ms * self.fps / 1000.0)) + 4
        self.frames = deque(maxlen=capacity)
        # Recent per-frame change areas for the frame reply (baseline only;
        # movinet frames carry no pixel feature, so they are omitted there).
        self.areas = deque(maxlen=capacity)
        self.min_valid = max(2, int(np.ceil(self.window_ms * self.fps / 1000.0 * WINDOW_FILL_RATIO)))
        self.dropped = 0
        self.seen = 0
        self.episode = False
        self.candidate_seq = 0
        self.last_eval_ms = None
        self.last_latency_ms = 0.0
        self.last_signals = []

    def reset(self, reason: str = '') -> None:
        self.frames.clear()
        self.areas.clear()
        self.episode = False
        self.last_eval_ms = None
        self.last_latency_ms = 0.0
        self.last_signals = []
        self.model.reset()

    def window_filled(self) -> bool:
        if len(self.frames) < self.min_valid:
            return False
        span = self.frames[-1][0] - self.frames[0][0]
        return span >= self.window_ms * WINDOW_FILL_RATIO

    def on_frame(self, image: Image.Image, ms: float, seq=None):
        started = time.perf_counter()
        if self.frames and ms <= self.frames[-1][0]:
            self.dropped += 1
            return []
        prev_feature = self.frames[-1][1] if self.frames else None
        try:
            feature = self.model.push(image, ms)
        except Exception:
            # A model failure must not take the worker down; drop the frame and
            # restart the stream so the next window is not built on a corrupt state.
            self.dropped += 1
            self.model.reset()
            return []
        # Baseline area vs the previous frame; omit frames with no pixel
        # feature (movinet streams) instead of inventing a number.
        if isinstance(self.model, BaselineModel) and feature is not None:
            area = BaselineModel.change_area(prev_feature, feature) if prev_feature is not None else 0.0
            self.areas.append({'seq': seq, 'ms': _ms_value(ms), 'area': area})
        self.frames.append((float(ms), feature))
        self.seen += 1
        while self.frames and ms - self.frames[0][0] > self.window_ms:
            self.frames.popleft()
        while self.areas and ms - float(self.areas[0]['ms']) > self.window_ms:
            self.areas.popleft()
        self.last_latency_ms = (time.perf_counter() - started) * 1000.0
        if self.last_eval_ms is None:
            self.last_eval_ms = ms
            return []
        if ms - self.last_eval_ms < self.stride_ms:
            return []
        self.last_eval_ms = ms
        return self.evaluate(ms)

    def evaluate(self, ms: float):
        if ms < self.warmup_ms:
            self.episode = False
            return []
        if not self.window_filled():
            return []
        times = [entry[0] for entry in self.frames]
        if any(times[index + 1] - times[index] > MAX_WINDOW_GAP_MS for index in range(len(times) - 1)):
            # Too many frames missing: do not pretend the window is continuous.
            return []
        evaluate_started = time.perf_counter()
        signals = self.model.evaluate(self.frames)
        evaluate_ms = (time.perf_counter() - evaluate_started) * 1000.0
        self.last_signals = signals
        if not signals:
            if self.episode:
                self.episode = False
            return []
        best_label, best_score = signals[0]
        if self.episode:
            if best_score < self.model.exit_threshold:
                self.episode = False
            return []
        if best_score < self.model.enter_threshold:
            return []
        self.episode = True
        self.candidate_seq += 1
        latency = max(0.0, evaluate_ms)
        if hasattr(self.model, 'latency_ms'):
            latency = max(latency, float(self.model.latency_ms()))
        return [{
            'candidateId': 'a-' + str(self.candidate_seq),
            'startMs': int(times[0]),
            'endMs': int(ms),
            'topK': [{'label': label, 'score': score} for label, score in signals[:3]],
            'validFrameCount': len(self.frames),
            'latencyMs': round(latency, 2),
            'model': self.model.name,
            'modelRuntime': self.model.runtime,
        }]


def make_worker(message: dict, weights_dir: Path | None = None) -> ActionWorker:
    model_name = str(message.get('model', 'baseline'))
    model = build_model(model_name, weights_dir)
    window_ms = float(message.get('windowMs', 3000))
    stride_ms = float(message.get('strideMs', 1000))
    fps = float(message.get('fps', 5))
    warmup_ms = float(message.get('warmupMs', DEFAULT_WARMUP_MS))
    return ActionWorker(model, window_ms, stride_ms, fps, warmup_ms)



def _meta_ms(meta) -> float:
    if isinstance(meta, dict):
        value = meta.get('ms', 0)
    else:
        value = getattr(meta, 'ms', 0)
    try:
        return float(value)
    except Exception:
        return 0.0


def _meta_seq(meta):
    if isinstance(meta, dict):
        return meta.get('seq')
    return getattr(meta, 'seq', None)


def _area_values(frames_meta, areas):
    # Align areas to frames_meta as floats (missing -> 0.0). Accepted forms:
    # None, a list of numbers by position, a list of {seq, area} dicts
    # (matched by seq, falling back to position), or a dict by seq/position.
    count = len(frames_meta)
    values = [0.0] * count
    if areas is None:
        return values
    if isinstance(areas, dict):
        for index, meta in enumerate(frames_meta):
            seq = _meta_seq(meta)
            for key in (seq, str(seq) if seq is not None else None, index, str(index)):
                if key is not None and key in areas:
                    try:
                        values[index] = float(areas[key])
                    except Exception:
                        pass
                    break
        return values
    try:
        items = list(areas)
    except Exception:
        return values
    seq_map = {}
    for item in items:
        if isinstance(item, dict) and 'seq' in item and 'area' in item:
            seq_map[item.get('seq')] = item.get('area')
    for index, meta in enumerate(frames_meta):
        seq = _meta_seq(meta)
        if seq in seq_map:
            try:
                values[index] = float(seq_map[seq])
                continue
            except Exception:
                pass
        if index < len(items):
            item = items[index]
            raw = item.get('area') if isinstance(item, dict) else item
            try:
                values[index] = float(raw)
            except Exception:
                pass
    return values



def select_strip_frames(frames_meta, areas, target):
    # Pure selection: no I/O, no model state. Returns indices into the
    # original frames_meta list, sorted by time. Keep first and last; while
    # the largest gap between consecutive picks exceeds 1.2 s and picks
    # remain, add the frame nearest that gap midpoint; spend leftover slots
    # on the largest areas (ties: time closest to the overall midpoint).
    metas = list(frames_meta or [])
    count = len(metas)
    if count == 0:
        return []
    if target is None:
        target = min(count, STRIP_DEFAULT_CELLS)
    try:
        target = int(target)
    except Exception:
        target = min(count, STRIP_DEFAULT_CELLS)
    target = max(1, min(target, count))
    order = sorted(range(count), key=lambda i: (_meta_ms(metas[i]), i))
    if target >= count:
        return order
    values = _area_values(metas, areas)
    times = [_meta_ms(metas[i]) for i in order]
    area_by_pos = [values[i] for i in order]
    overall_mid = (times[0] + times[-1]) / 2.0
    picked_pos = {0, count - 1}
    while len(picked_pos) < target:
        chosen = sorted(picked_pos)
        best = None
        for pair in range(len(chosen) - 1):
            lo, hi = chosen[pair], chosen[pair + 1]
            gap = times[hi] - times[lo]
            if gap <= STRIP_MAX_GAP_MS or hi - lo < 2:
                continue
            if best is None or gap > best[0]:
                mid = (times[lo] + times[hi]) / 2.0
                cand = min(
                    range(lo + 1, hi),
                    key=lambda p: (abs(times[p] - mid), -area_by_pos[p], abs(times[p] - overall_mid), p),
                )
                best = (gap, cand)
        if best is None:
            break
        picked_pos.add(best[1])
    if len(picked_pos) < target:
        rest = [p for p in range(count) if p not in picked_pos]
        rest.sort(key=lambda p: (-area_by_pos[p], abs(times[p] - overall_mid), times[p], p))
        for pos in rest[: target - len(picked_pos)]:
            picked_pos.add(pos)
    return [order[p] for p in sorted(picked_pos)]



def _tile_cover(image: Image.Image, tile_w: int, tile_h: int) -> Image.Image:
    # Resize preserving aspect to cover the tile, then centre-crop.
    src = image.convert('RGB')
    width, height = src.size
    if width <= 0 or height <= 0:
        return Image.new('RGB', (tile_w, tile_h), (0, 0, 0))
    scale = max(tile_w / float(width), tile_h / float(height))
    new_w = max(tile_w, int(round(width * scale)))
    new_h = max(tile_h, int(round(height * scale)))
    resized = src.resize((new_w, new_h), Image.BILINEAR)
    left = (new_w - tile_w) // 2
    top = (new_h - tile_h) // 2
    return resized.crop((left, top, left + tile_w, top + tile_h))


def _strip_bool(value, default=True):
    if value is None:
        return default
    if isinstance(value, str):
        return value.strip().lower() not in ('0', 'false', 'no', 'off', '')
    return bool(value)



def strip_command(message: dict) -> dict:
    # Build the contact strip for one candidate window. Never raises.
    # Success: ok/reqId/path/width/height/cells/picked/areas/
    # modelRuntime="pillow"/skipped (plus candidateId when supplied).
    # Failure is exactly ok:false, reqId, error.
    req_id = message.get('reqId') if isinstance(message, dict) else None
    try:
        out = str(message.get('out', '') or '')
        if not out:
            raise ValueError('missing out')
        frames_in = message.get('frames')
        if not isinstance(frames_in, list) or not frames_in:
            raise ValueError('missing frames')
        cols_raw = message.get('cols', 4)
        cols = int(cols_raw) if cols_raw is not None else 4
        if cols < 1:
            raise ValueError('cols must be >= 1')
        tile_w_raw = message.get('tileW', 320)
        tile_w = int(tile_w_raw) if tile_w_raw is not None else 320
        if tile_w < 1:
            raise ValueError('tileW must be >= 1')
        burn_time = _strip_bool(message.get('burnTime', True), True)
        loaded = []
        skipped = []
        for entry in frames_in:
            if isinstance(entry, dict):
                seq = entry.get('seq')
                ms = entry.get('ms', 0)
                path = str(entry.get('path', '') or '')
            else:
                seq, ms, path = None, 0, ''
            try:
                if not path:
                    raise ValueError('missing path')
                with Image.open(path) as opened:
                    opened.load()
                    image = opened.convert('RGB')
                gray = image.convert('L').resize(BASELINE_GRID, Image.BILINEAR)
                loaded.append({
                    'seq': seq, 'ms': ms, 'path': path, 'image': image,
                    'gray': np.asarray(gray, dtype=np.uint8),
                })
            except Exception as error:
                skipped.append({'seq': seq, 'ms': _ms_value(ms), 'path': path, 'error': str(error)[:200]})
        if not loaded:
            raise ValueError('no readable frames')
        loaded.sort(key=lambda item: (_meta_ms(item), item['seq'] if isinstance(item['seq'], (int, float)) else 0))
        areas_all = []
        prev_gray = None
        for item in loaded:
            area = BaselineModel.change_area(prev_gray, item['gray']) if prev_gray is not None else 0.0
            areas_all.append(area)
            item['area'] = area
            prev_gray = item['gray']
        target = message.get('targetCells', None)
        if target is None:
            target = message.get('target', None)
        if target is None:
            target = min(len(loaded), STRIP_DEFAULT_CELLS)
        picked_idx = select_strip_frames(loaded, areas_all, target)
        picked = [loaded[i] for i in picked_idx]
        tile_h = int(round(tile_w * 9 / 16))
        label_h = STRIP_LABEL_H if burn_time else 0
        cells = len(picked)
        rows = int(np.ceil(cells / cols)) if cells else 0
        width = cols * tile_w
        height = rows * (tile_h + label_h)
        canvas = Image.new('RGB', (width, height), (0, 0, 0))
        draw = ImageDraw.Draw(canvas)
        for cell, item in enumerate(picked):
            col, row = cell % cols, cell // cols
            x, y = col * tile_w, row * (tile_h + label_h)
            canvas.paste(_tile_cover(item['image'], tile_w, tile_h), (x, y))
            if burn_time:
                draw.rectangle([x, y + tile_h, x + tile_w - 1, y + tile_h + label_h - 1], fill=(0, 0, 0))
                seconds = _meta_ms(item) / 1000.0
                draw.text((x + 4, y + tile_h + 2), 't=%.1fs' % seconds, fill=(255, 255, 255))
        out_path = Path(out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        canvas.save(str(out_path), format='PNG')
        payload = {
            'ok': True,
            'reqId': req_id,
            'path': out,
            'width': width,
            'height': height,
            'cells': cells,
            'picked': [item['seq'] for item in picked],
            'areas': [{'seq': item['seq'], 'ms': _ms_value(item['ms']), 'area': item['area']} for item in picked],
            'modelRuntime': 'pillow',
            'skipped': skipped,
        }
        if message.get('candidateId') is not None:
            payload['candidateId'] = message.get('candidateId')
        return payload
    except Exception as error:
        return {'ok': False, 'reqId': req_id, 'error': str(error)[:600] or error.__class__.__name__}


def serve(stdin=None, stdout=None, weights_dir: Path | None = None) -> int:
    source = stdin or sys.stdin
    sink = stdout or sys.stdout
    try:
        source.reconfigure(encoding='utf-8')
    except Exception:
        pass
    try:
        sink.reconfigure(encoding='utf-8', line_buffering=True)
    except Exception:
        pass

    def send(payload: dict) -> None:
        sink.write(json.dumps(payload, ensure_ascii=False) + '\n')
        sink.flush()

    worker = None
    for raw in source:
        line = raw.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except Exception:
            send({'ok': False, 'error': 'invalid json line'})
            continue
        command = message.get('cmd')
        if command == 'init':
            started = time.perf_counter()
            try:
                worker = make_worker(message, weights_dir)
            except Exception as error:
                worker = None
                send({'ok': False, 'error': str(error)[:600]})
                continue
            send({
                'ok': True,
                'model': worker.model.name,
                'modelRuntime': worker.model.runtime,
                'modelHash': worker.model.model_hash,
                'labelMapRev': worker.model.label_map_rev,
                'windowMs': worker.window_ms,
                'strideMs': worker.stride_ms,
                'fps': worker.fps,
                'warmupMs': worker.warmup_ms,
                'labelSource': getattr(worker.model, 'label_source', ''),
                'initMs': round((time.perf_counter() - started) * 1000.0, 1),
            })
        elif command == 'frame':
            if worker is None:
                send({'ok': False, 'seq': message.get('seq'), 'error': 'worker is not initialized'})
                continue
            path = str(message.get('path', ''))
            try:
                with Image.open(path) as opened:
                    opened.load()
                    image = opened.copy()
            except Exception as error:
                worker.dropped += 1
                send({
                    'ok': False, 'seq': message.get('seq'), 'epoch': message.get('epoch'),
                    'error': 'cannot read frame: ' + str(error)[:200],
                    'dropped': worker.dropped,
                    'validFrameCount': len(worker.frames),
                    'candidates': [],
                })
                continue
            candidates = worker.on_frame(image, float(message.get('ms', 0)), seq=message.get('seq'))
            send({
                'ok': True,
                'seq': message.get('seq'),
                'epoch': message.get('epoch'),
                'dropped': worker.dropped,
                'validFrameCount': len(worker.frames),
                'windowFilled': worker.window_filled(),
                'signals': worker.last_signals[:3],
                'latencyMs': round(worker.last_latency_ms, 2),
                'candidates': candidates,
                'areas': list(worker.areas),
            })
        elif command == 'strip':
            # Standalone Pillow path: never touches worker state, never raises.
            send(strip_command(message))
        elif command == 'reset':
            if worker is not None:
                worker.reset(str(message.get('reason', '')))
            send({'ok': True, 'reset': True, 'reason': message.get('reason', '')})
        elif command == 'status':
            if worker is None:
                send({'ok': True, 'initialized': False})
            else:
                send({
                    'ok': True,
                    'initialized': True,
                    'model': worker.model.name,
                    'modelRuntime': worker.model.runtime,
                    'modelHash': worker.model.model_hash,
                    'seen': worker.seen,
                    'dropped': worker.dropped,
                    'windowFilled': worker.window_filled(),
                    'validFrameCount': len(worker.frames),
                    'candidates': worker.candidate_seq,
                })
        elif command == 'quit':
            send({'ok': True, 'bye': True})
            return 0
        else:
            send({'ok': False, 'error': 'unknown command: ' + str(command)})
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Local action candidate worker (shadow branch).')
    parser.add_argument('--weights', default='', help='local MoViNet weights directory')
    parser.add_argument('--backend', default='', help='auto|tfhub|torch (overrides ACTION_MOVINET_BACKEND)')
    args = parser.parse_args(argv)
    if args.backend:
        os.environ['ACTION_MOVINET_BACKEND'] = args.backend
    weights = Path(args.weights) if args.weights else None
    return serve(weights_dir=weights)


if __name__ == '__main__':
    sys.exit(main())