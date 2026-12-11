"""音乐支路独立侧车（契约 2.2，端口默认 8771）。

它是**另一个进程**，不是 audio/service.py 的一部分：音乐支路要加载 torch 权重、
要吃 48 kHz 立体声 PCM、要被 /stop 一键清空，而主音频侧车管的是 ASR 和氛围特征。
两者混在一起，模型一卡就把 ASR 也拖住——契约第 0 节禁止原链路等待新支路。

端点（契约原文的形状，字段名不改）：
  POST /start   {"source":"window"|"file", "helper","dotnet","hwnd","pid",
                 "path","track","pacing","model","windowMs","strideMs","labels"}
                -> {"ok":true,"epoch":1,"modelHash":"…","labelMapRev":1}
  POST /stop    -> {"ok":true}
  GET  /health  -> {"running","epoch","queueDepth","model","lastError","frames","resets", …}
  GET  /events?since=<id> -> {"events":[…],"nextId":7}
  POST /shutdown -> 关进程（测试与 Host 退出用）

运行时规则：
- 5 秒环形缓冲（48 kHz 立体声），按 strideMs 取 5 秒窗；窗没填满不提名；
- 单窗推理超时丢窗，队列满丢最旧，两个计数都进 health；
- 停采/换源/停止：清环、epoch+1，迟到结果（epoch 过期）只计数、不入事件；
- probe 模式：只出 musicPresent 与特征摘要，标签集为空，labelsCalibrated:false；
- 无音乐段 decided 一律 "none"，不硬报曲风。
"""

import argparse
import json
import os
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault("PYTHONUTF8", "1")

import numpy as np  # noqa: E402  (放在环境变量之后，见 audio/service.py 的同一习惯)

from music_analyzer import LABEL_MAP_REV, LinearHead, MusicAnalyzer  # noqa: E402
from music_features import SAMPLE_RATE  # noqa: E402
from music_file import FileAudioSource  # noqa: E402
from music_ring import MusicRing, WindowPlanner  # noqa: E402
from music_tap import MusicTapStream, valid_pid  # noqa: E402

CHANNELS = 2
CHUNK_MS = 100
CHUNK_FRAMES = int(SAMPLE_RATE * CHUNK_MS / 1000)
RING_SEC = 5.0
MAX_EVENTS = 200
PENDING_LIMIT = 2
DEFAULT_WINDOW_MS = 5000
DEFAULT_STRIDE_MS = 2500
WINDOW_RANGE = (3000, 8000)
STRIDE_RANGE = (1000, 5000)
SOURCES = ("window", "file")
# realtime：按墙上时钟喂（模拟实时）；fast：全速读、队列满丢最旧（压测用）；
# drain：全速读但在队列满时等推理（离线评测用，保证每个窗都跑一次、不丢窗）。
PACINGS = ("realtime", "fast", "drain")


def parse_labels(value):
    """labels 接受数组或逗号串两种形态；空串/纯空白一律当成「没有标签」。

    Host 的配置字段是一个字符串（默认空串），如果原样塞进 /start，
    侧车会把它当成一个空标签。这里统一归一化，免得调用方各写一遍。
    """
    if value is None:
        return []
    if isinstance(value, str):
        parts = value.split(",")
    elif isinstance(value, (list, tuple)):
        parts = list(value)
    else:
        return []
    labels = []
    for part in parts:
        text = str(part).strip()
        if text and text not in labels:
            labels.append(text)
    return labels


def _clamp_int(value, low, high, fallback):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return fallback
    return max(low, min(high, number))


class MusicService:
    """一个进程只跑一条支路；所有可变量都在锁里改。"""

    def __init__(self, encoder=None, clock=time.time, monotonic=time.monotonic, root=None,
                 default_model="mert_v1_95m"):
        self.root = root or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        self._clock = clock
        self._mono = monotonic
        self._encoder = encoder
        self._lock = threading.RLock()
        self._epoch = 0
        self._running = False
        self._source_kind = ""
        self._source = None
        self._source_thread = None
        self._worker_thread = None
        self._stop = threading.Event()
        self._source_done = False
        self._ring = MusicRing(int(RING_SEC * SAMPLE_RATE), CHANNELS)
        self._planner = WindowPlanner(DEFAULT_WINDOW_MS * SAMPLE_RATE // 1000,
                                      DEFAULT_STRIDE_MS * SAMPLE_RATE // 1000)
        self._pending = deque()
        self._events = deque(maxlen=MAX_EVENTS)
        self._next_id = 1
        self._frames = 0
        self._windows = 0
        self._drops = 0
        self._dropped_ms = 0
        self._timeouts = 0
        self._late = 0
        self._resets = 0
        self._last_error = ""
        self._started_at = 0.0
        self._ended_at = 0.0
        self._window_ms = DEFAULT_WINDOW_MS
        self._stride_ms = DEFAULT_STRIDE_MS
        self._window_frames = self._window_ms * SAMPLE_RATE // 1000
        self._stride_frames = self._stride_ms * SAMPLE_RATE // 1000
        self._infer_timeout_ms = 0
        self._pacing = "realtime"
        self._analyzer = MusicAnalyzer(encoder=encoder, model_name=default_model)
        self._requested_labels = []
        self._infer_ms = deque(maxlen=200)
        self._inferring = False
        self._source_info = {}

    # ------------------------------------------------------------------
    # 生命周期
    # ------------------------------------------------------------------
    def start(self, body):
        body = body if isinstance(body, dict) else {}
        source_kind = str(body.get("source") or "window")
        if source_kind not in SOURCES:
            return {"ok": False, "error": "source 必须是 window 或 file"}
        try:
            window_ms = int(body.get("windowMs") or DEFAULT_WINDOW_MS)
            stride_ms = int(body.get("strideMs") or DEFAULT_STRIDE_MS)
        except (TypeError, ValueError):
            return {"ok": False, "error": "windowMs/strideMs 必须是整数"}
        if not WINDOW_RANGE[0] <= window_ms <= WINDOW_RANGE[1]:
            return {"ok": False, "error": "windowMs 必须在 %d-%d 之间" % WINDOW_RANGE}
        if not STRIDE_RANGE[0] <= stride_ms <= STRIDE_RANGE[1]:
            return {"ok": False, "error": "strideMs 必须在 %d-%d 之间" % STRIDE_RANGE}
        if stride_ms > window_ms:
            return {"ok": False, "error": "strideMs 不能大于 windowMs"}
        pacing = str(body.get("pacing") or "realtime")
        if pacing not in PACINGS:
            return {"ok": False, "error": "pacing 必须是 realtime 或 fast"}
        model_name = str(body.get("model") or "mert_v1_95m")
        labels = parse_labels(body.get("labels"))

        # 先停掉上一条（换源必须清环、epoch+1），再做任何可能失败的事。
        self._teardown("restart")

        source = None
        try:
            if source_kind == "window":
                hwnd = body.get("hwnd")
                pid = body.get("pid")
                helper = body.get("helper")
                if not isinstance(hwnd, str) or not hwnd.lower().startswith("0x"):
                    raise RuntimeError("window 源需要 hwnd（0x 开头的十六进制字符串）")
                if not valid_pid(pid):
                    raise RuntimeError("window 源需要 pid（正整数）")
                if not helper:
                    raise RuntimeError("window 源需要 helper（WindowAudioProbe.dll 路径）")
                source = MusicTapStream(helper, hwnd, pid, on_failure=lambda error: self._fail_latest(error),
                                        dotnet=body.get("dotnet") or "dotnet")
                source_info = source.open()
            else:
                path = str(body.get("path") or "")
                if not path:
                    raise RuntimeError("file 源需要 path")
                source = FileAudioSource(path, track=body.get("track") or 0)
                source_info = source.open()
        except Exception as error:  # noqa: BLE001 - 启动失败要回 JSON，不是断连接
            if source is not None:
                try:
                    source.close()
                except Exception:  # noqa: BLE001
                    pass
            with self._lock:
                self._last_error = str(error)
            return {"ok": False, "error": str(error)}

        # 模型可以失败：缺权重/缺 torch 就降级成 baseline 特征，仍然是可用的 probe 模式。
        analyzer, model_error = self._build_analyzer(body, model_name, labels)
        with self._lock:
            self._epoch += 1
            epoch = self._epoch
            self._source_kind = source_kind
            self._source = source
            self._source_info = source_info or {}
            self._analyzer = analyzer
            self._requested_labels = labels
            self._window_ms = window_ms
            self._stride_ms = stride_ms
            self._window_frames = window_ms * SAMPLE_RATE // 1000
            self._stride_frames = stride_ms * SAMPLE_RATE // 1000
            self._ring = MusicRing(int(max(RING_SEC * 1000, window_ms) * SAMPLE_RATE / 1000), CHANNELS)
            self._planner = WindowPlanner(self._window_frames, self._stride_frames)
            self._pending.clear()
            self._events.clear()
            self._frames = 0
            self._windows = 0
            self._drops = 0
            self._dropped_ms = 0
            self._timeouts = 0
            self._late = 0
            self._last_error = model_error
            self._infer_ms.clear()
            self._pacing = pacing
            self._infer_timeout_ms = _clamp_int(body.get("inferTimeoutMs"), 200, 60000,
                                                max(2000, stride_ms))
            self._source_done = False
            self._running = True
            self._started_at = self._clock()
            self._ended_at = 0.0
            self._stop = threading.Event()
            stop = self._stop
            source_thread = threading.Thread(target=self._capture, args=(epoch, source, stop),
                                             name="music-capture", daemon=True)
            worker_thread = threading.Thread(target=self._infer, args=(epoch, analyzer, stop),
                                             name="music-infer", daemon=True)
            self._source_thread = source_thread
            self._worker_thread = worker_thread
        source_thread.start()
        worker_thread.start()
        model_hash = analyzer.model_hash
        return {
            "ok": True, "epoch": epoch, "modelHash": model_hash, "labelMapRev": LABEL_MAP_REV,
            "model": analyzer.model_name, "mode": "probe" if not analyzer.labels_calibrated() else "head",
            "modelReady": analyzer.model_ready(), "labelsCalibrated": analyzer.labels_calibrated(),
            "source": source_kind, "windowMs": window_ms, "strideMs": stride_ms,
            "labels": analyzer.head.labels if analyzer.labels_calibrated() else [],
            "requestedLabels": labels, "pacing": pacing, "error": model_error,
        }

    def _build_analyzer(self, body, model_name, labels):
        """按 /start 的请求装配分析器；模型失败只降级，不阻止 /start 成功。"""
        encoder = self._encoder
        error = ""
        if model_name == "baseline_mfcc":
            encoder = None  # 显式的无模型模式：给测试与「权重装不上」的降级用
        elif encoder is None:
            try:
                from music_mert import MANIFEST as DEFAULT_MANIFEST  # noqa: PLC0415
                from music_mert import MertEncoder  # noqa: PLC0415 - 只有需要时才导入 torch 侧

                encoder = MertEncoder(manifest_path=body.get("weightsManifest") or DEFAULT_MANIFEST,
                                      threads=body.get("threads"))
            except Exception as exception:  # noqa: BLE001
                error = "MERT 不可用：%s" % str(exception)[:200]
                encoder = None
        head = None
        head_path = body.get("head")
        if head_path:
            try:
                head = LinearHead.load(head_path)
            except Exception as exception:  # noqa: BLE001
                error = (error + "；" if error else "") + "线性头加载失败：%s" % str(exception)[:200]
        elif labels:
            error = (error + "；" if error else "") + "没有校准过的线性头，%d 个标签被忽略，走 probe 模式" % len(labels)
        analyzer = MusicAnalyzer(encoder=encoder, head=head, present_threshold=body.get("presentThreshold"),
                                 label_floor=body.get("labelFloor"), model_name=model_name)
        if encoder is not None and not analyzer.ensure_model():
            status = analyzer.model_status()
            error = (error + "；" if error else "") + "MERT 未就绪：%s" % (status.get("error") or "未知原因")
        return analyzer, error

    def stop(self, reason="stopped"):
        error = self._teardown(reason)
        return {"ok": True, "error": error}

    def _teardown(self, reason):
        """清环、epoch+1、等在途推理自然结束（它会被 epoch 判为迟到）。"""
        with self._lock:
            was_running = self._running
            source = self._source
            source_thread = self._source_thread
            worker_thread = self._worker_thread
            stop = self._stop
            self._running = False
            self._source_done = True
            self._epoch += 1
            # resets 统计的是「清环」次数：一次真实采集中断或重建才 +1，
            # 文件源自然读完后再 start 也算一次重建。
            if was_running or self._source_kind:
                self._resets += 1
            self._ring.reset()
            self._planner.reset()
            self._pending.clear()
            self._source = None
            self._source_thread = None
            self._worker_thread = None
            self._ended_at = self._clock()
        if stop is not None:
            stop.set()
        if source is not None:
            try:
                source.close()
            except Exception as error:  # noqa: BLE001 - 关闭失败只记日志
                with self._lock:
                    self._last_error = "关闭音频源失败：%s" % str(error)[:200]
        for thread in (source_thread, worker_thread):
            if thread is not None and thread.is_alive():
                thread.join(timeout=1.0)
        return self._last_error

    # ------------------------------------------------------------------
    # 音频线程
    # ------------------------------------------------------------------
    def _capture(self, epoch, source, stop):
        try:
            while not stop.is_set():
                if epoch != self._epoch:
                    return
                try:
                    chunk = source.read(CHUNK_FRAMES)
                except Exception as error:  # noqa: BLE001 - 采集失败不能抛到主线程
                    self._fail(epoch, str(error))
                    return
                if chunk is None or len(chunk) == 0:
                    self._finish(epoch)
                    return
                if self._pacing == "realtime" and self._source_kind == "file":
                    stop.wait(len(chunk) / float(SAMPLE_RATE))
                elif self._pacing == "drain":
                    # 等推理腾出位置，而不是把窗挤掉：离线评测要的是全覆盖。
                    while not stop.wait(0.005):
                        with self._lock:
                            if epoch != self._epoch:
                                return
                            if len(self._pending) < PENDING_LIMIT:
                                break
                with self._lock:
                    if epoch != self._epoch or stop.is_set():
                        return
                    self._ring.append(chunk)
                    self._frames += int(len(chunk))
                    self._plan(epoch)
        except Exception as error:  # noqa: BLE001 - 任何异常都要转成 lastError
            self._fail(epoch, "%s: %s" % (type(error).__name__, str(error)[:300]))

    def _plan(self, epoch):
        """在锁内调用：把该提名的窗交给推理线程；窗被挤掉时记缺口。"""
        while True:
            end = self._planner.due(self._ring.total)
            if end is None:
                return
            window = self._ring.window(end, self._window_frames)
            self._planner.mark(end)
            if window is None:
                self._drops += 1
                self._dropped_ms += self._stride_ms
                continue
            if len(self._pending) >= PENDING_LIMIT:
                self._pending.popleft()
                self._drops += 1
                self._dropped_ms += self._stride_ms
            self._pending.append((epoch, end, window, self._mono()))

    def _infer(self, epoch, analyzer, stop):
        while not stop.is_set():
            if epoch != self._epoch:
                return
            item = None
            with self._lock:
                if self._pending:
                    item = self._pending.popleft()
                empty = not self._pending
                settled = self._source_done and not item and empty
            if item is None:
                if settled:
                    with self._lock:
                        if self._source_done and not self._pending and epoch == self._epoch:
                            self._running = False
                            self._ended_at = self._clock()
                    return
                stop.wait(0.02)
                continue
            item_epoch, end_frame, window, queued_at = item
            started = self._mono()
            with self._lock:
                self._inferring = True
            try:
                result = analyzer.analyze(window)
            except Exception as error:  # noqa: BLE001 - 一窗坏掉不能停支路
                with self._lock:
                    self._inferring = False
                self._fail(epoch, "单窗推理失败：%s: %s" % (type(error).__name__, str(error)[:200]))
                continue
            elapsed_ms = int((self._mono() - started) * 1000)
            latency_ms = int((self._mono() - queued_at) * 1000)
            with self._lock:
                self._inferring = False
                if item_epoch != self._epoch or stop.is_set():
                    self._late += 1
                    continue
                if elapsed_ms > self._infer_timeout_ms:
                    # 契约：单窗推理超时丢窗并记 queueDepth，不把过期结论当结论。
                    self._timeouts += 1
                    continue
                self._infer_ms.append(elapsed_ms)
                self._windows += 1
                event = {
                    "id": self._next_id,
                    "kind": "music-shadow",
                    "at": int(self._clock() * 1000),
                    "model": result.get("model"),
                    "modelHash": result.get("modelHash"),
                    "labelMapRev": result.get("labelMapRev", LABEL_MAP_REV),
                    "windowMs": self._window_ms,
                    "windowStartMs": max(0, int((end_frame - self._window_frames) * 1000 // SAMPLE_RATE)),
                    "windowEndMs": int(end_frame * 1000 // SAMPLE_RATE),
                    "mode": result.get("mode"),
                    "scores": result.get("scores") or {},
                    "labels": result.get("labels") or [],
                    "musicPresent": result.get("musicPresent"),
                    "musicPresentSource": result.get("musicPresentSource"),
                    "decided": result.get("decided"),
                    "features": result.get("features"),
                    "latencyMs": latency_ms,
                    "queueDepth": len(self._pending),
                }
                self._next_id += 1
                self._events.append(event)

    def _fail(self, epoch, error):
        with self._lock:
            if epoch != self._epoch:
                return
            self._last_error = str(error)[:400]
            self._running = False
            self._source_done = True
            self._epoch += 1
            self._resets += 1
            self._ring.reset()
            self._planner.reset()
            self._pending.clear()
            self._ended_at = self._clock()

    def _fail_latest(self, error):
        self._fail(self._epoch, error)

    def _finish(self, epoch):
        """文件源自然读完：让在途与排队的窗跑完，不丢尾巴。"""
        with self._lock:
            if epoch != self._epoch:
                return
            self._source_done = True
            self._ended_at = self._clock()

    # ------------------------------------------------------------------
    # 查询
    # ------------------------------------------------------------------
    def health(self):
        with self._lock:
            analyzer = self._analyzer
            recent = list(self._infer_ms)
            source = self._source
            payload = {
                "ok": True,
                "running": self._running,
                "epoch": self._epoch,
                "queueDepth": len(self._pending),
                "inferring": self._inferring,
                "model": analyzer.model_name,
                "modelHash": analyzer.model_hash,
                "modelReady": analyzer.model_ready(),
                "labelsCalibrated": analyzer.labels_calibrated(),
                "labels": analyzer.head.labels if analyzer.labels_calibrated() else [],
                "requestedLabels": list(self._requested_labels),
                "mode": "head" if analyzer.labels_calibrated() else "probe",
                "lastError": self._last_error,
                "frames": self._frames,
                "resets": self._resets,
                "windows": self._windows,
                "drops": self._drops,
                "droppedMs": self._dropped_ms,
                "timeouts": self._timeouts,
                "late": self._late,
                "windowMs": self._window_ms,
                "strideMs": self._stride_ms,
                "source": self._source_kind,
                "pacing": self._pacing,
                "sourceEnded": self._source_done and not self._running,
                "startedAt": self._started_at,
                "endedAt": self._ended_at,
                "events": len(self._events),
                "nextId": self._next_id,
                "presentThreshold": round(float(analyzer.present_threshold), 3),
                "inferMs": {
                    "last": recent[-1] if recent else None,
                    "p50": int(np.median(recent)) if recent else None,
                    "p95": int(np.percentile(recent, 95)) if recent else None,
                    "timeoutMs": self._infer_timeout_ms,
                },
                "modelStatus": analyzer.model_status(),
                "sourceInfo": dict(self._source_info),
            }
            if source is not None and hasattr(source, "status"):
                try:
                    payload["sourceStatus"] = source.status()
                except Exception:  # noqa: BLE001 - 诊断不该让 health 失败
                    payload["sourceStatus"] = None
            return payload

    def events(self, since=0):
        try:
            cursor = int(since)
        except (TypeError, ValueError):
            cursor = 0
        with self._lock:
            rows = [dict(event) for event in self._events if event["id"] > cursor]
            return {"events": rows, "nextId": self._next_id, "running": self._running,
                    "epoch": self._epoch}

    def shutdown(self):
        self._teardown("shutdown")


class Handler(BaseHTTPRequestHandler):
    server_version = "dsh-game-companion-music/1.0"

    def log_message(self, fmt, *args):  # noqa: A003 - 保持日志安静
        pass

    def _json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        length = int(self.headers.get("content-length") or 0)
        if length <= 0:
            return {}
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            return body if isinstance(body, dict) else {}
        except Exception:  # noqa: BLE001
            return {}

    def do_GET(self):  # noqa: N802
        path, _, query = self.path.partition("?")
        service = self.server.music
        if path == "/health":
            self._json(200, service.health())
            return
        if path == "/events":
            since = 0
            for part in query.split("&"):
                if part.startswith("since="):
                    since = part[6:]
            self._json(200, service.events(since))
            return
        self._json(404, {"error": "unknown path"})

    def do_POST(self):  # noqa: N802
        path = self.path.partition("?")[0]
        service = self.server.music
        if path == "/start":
            payload = dict(getattr(self.server, "music_defaults", None) or {})
            payload.update(self._body())
            try:
                result = service.start(payload)
            except Exception as error:  # noqa: BLE001 - 永远回 JSON
                result = {"ok": False, "error": "%s: %s" % (type(error).__name__, str(error)[:300])}
            self._json(200, result)
            return
        if path == "/stop":
            self._json(200, service.stop())
            return
        if path == "/shutdown":
            self._json(200, {"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        self._json(404, {"error": "unknown path"})


def main(argv=None):
    parser = argparse.ArgumentParser(description="音乐支路侧车（MERT probe / MFCC 降级）")
    parser.add_argument("--port", type=int, default=8771)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--helper", help="WindowAudioProbe 助手路径（window 源的默认值）")
    parser.add_argument("--dotnet", default="dotnet", help="启动助手用的 dotnet 命令")
    parser.add_argument("--model", default="mert_v1_95m", help="模型名；baseline_mfcc 表示不加载权重")
    parser.add_argument("--window-ms", type=int, default=DEFAULT_WINDOW_MS)
    parser.add_argument("--stride-ms", type=int, default=DEFAULT_STRIDE_MS)
    parser.add_argument("--weights-manifest", help="ml/music/weights.json 的路径")
    parser.add_argument("--head", help="校准过的线性头文件；没有就只能 probe")
    parser.add_argument("--parent-pid", type=int, help="该 Windows Host 进程退出时一起退出")
    parser.add_argument("--threads", type=int, help="torch 线程数")
    args = parser.parse_args(argv)

    if args.parent_pid is not None and os.name == "nt":
        from host_watchdog import watch_host

        if not valid_pid(args.parent_pid) or args.parent_pid == os.getpid():
            parser.error("--parent-pid must identify the Windows Host process")
        try:
            watch_host(args.parent_pid)
        except (OSError, RuntimeError) as error:
            parser.error("cannot watch --parent-pid: %s" % error)

    service = MusicService(encoder=None, default_model=args.model)
    service.defaults = {  # /start 可以覆盖；这里是命令行给的默认值
        "helper": args.helper, "dotnet": args.dotnet, "model": args.model,
        "windowMs": args.window_ms, "strideMs": args.stride_ms,
        "weightsManifest": args.weights_manifest, "head": args.head, "threads": args.threads,
    }
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.music = service
    server.music_defaults = service.defaults
    print("[music] listening on http://%s:%d" % (args.host, args.port), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        service.shutdown()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
