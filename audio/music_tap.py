"""监督 dotnet 助手的音乐旁路（--music-tap）：48 kHz 立体声 s16le + stderr NDJSON。

为什么复用 window_pcm.py 的形状而不是直接改它：16 kHz 单声道那条路是既有链路，
不能动；这里只服务音乐侧车。两条规则照抄并保留：

1. 两个输出管道各自独立排空：控制行不会被满的 PCM 管道挡住，空闲的 PCM 管道
   也不能掩盖目标退出。
2. stdin 只当存活租约：从不写入，父进程一死（或自己被杀）助手看到 EOF 就退出。

和 16 kHz 路不同的是**必须补零**：进程回环在目标完全静音时不会发静音包，如果
消费端不按墙上时钟补齐，时间轴会被压缩，5 秒窗就永远填不满。补进来的零就是
「这段没有声音」，不是伪造音频。
"""

import io
import json
import re
import subprocess
import threading
import time

import numpy as np

RATE = 48000
CHANNELS = 2
BYTES_PER_FRAME = 2 * CHANNELS
IDLE_GRACE_SEC = 0.10
MAX_PCM_BYTES = RATE * BYTES_PER_FRAME * 3
MAX_CONTROL_LINE = 8192


def hwnd_value(value):
    if isinstance(value, str) and re.fullmatch(r"0x[0-9a-f]{1,16}", value, re.IGNORECASE | re.ASCII):
        return int(value, 16)
    return 0


def valid_pid(value):
    return type(value) is int and 0 < value <= 0xFFFFFFFF


def verified_format(record, rate=RATE, channels=CHANNELS):
    """校验 ready.format；契约要求这里的值不许由消费端假设。"""
    fmt = record.get("format")
    if not isinstance(fmt, dict):
        return "ready 记录缺少 format"
    if fmt.get("encoding") != "pcm_s16le":
        return "编码不是 pcm_s16le：%r" % (fmt.get("encoding"),)
    for key, expected in (("sampleRate", rate), ("channels", channels)):
        value = fmt.get(key)
        if type(value) is not int or value != expected:
            return "%s 不是 %d：%r" % (key, expected, value)
    if "bitsPerSample" in fmt and fmt.get("bitsPerSample") != 16:
        return "bitsPerSample 不是 16：%r" % (fmt.get("bitsPerSample"),)
    return ""


class MusicTapStream:
    """一次采集代际：一个已验证的 HWND/PID，一个有界缓冲。"""

    def __init__(self, helper, hwnd, pid, on_failure, dotnet=None):
        self.helper = helper
        self.dotnet = dotnet or "dotnet"
        self.hwnd = hwnd
        self.pid = pid
        self.on_failure = on_failure
        self.format = None
        self.target = None
        self.bytes_received = 0
        self.chunks = 0
        self._cond = threading.Condition()
        self._close_lock = threading.Lock()
        self._child = None
        self._readers = []
        self._closed = False
        self._error = ""
        self._next_chunk_at = None
        self._pcm = bytearray()
        self._pcm_eof_at = None

    # ---- 生命周期 ------------------------------------------------------
    def open(self):
        with self._close_lock:
            with self._cond:
                self._check_open()
            if not self.helper:
                raise RuntimeError("窗口音乐助手未配置（需要 --helper 或 /start 里的 helper）")
            command = [self.dotnet, self.helper, "--music-tap", "--hwnd", self.hwnd,
                       "--expect-pid", str(self.pid)]
            try:
                child = subprocess.Popen(
                    command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    close_fds=True, bufsize=0, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            except OSError as error:
                raise RuntimeError("无法启动音乐助手（%r）：%s" % (self.dotnet, error)) from error
            self._child = child
            for reader in (self._drain_status, self._drain_pcm):
                thread = threading.Thread(target=reader, args=(child,), daemon=True, name=reader.__name__)
                thread.start()
                self._readers.append(thread)
        with self._cond:
            self._cond.wait_for(lambda: self.format is not None or self._closed or self._error, timeout=15)
            self._check_open()
            if self.format is None:
                raise RuntimeError("音乐助手 15 秒内没有给出 ready")
            return {"format": dict(self.format), "target": dict(self.target or {})}

    def _check_open(self):
        if self._error or self._closed:
            raise RuntimeError(self._error or "采集已取消")

    def _fail(self, error):
        with self._cond:
            if self._closed or self._error:
                return
            self._error = str(error)
            self._pcm.clear()
            self._cond.notify_all()
        self.on_failure(str(error))

    # ---- 管道 ---------------------------------------------------------
    def _accept_ready(self, record):
        format_problem = verified_format(record)
        if format_problem:
            raise ValueError("音乐助手 ready 格式不符：%s" % format_problem)
        target = record.get("target")
        if isinstance(target, dict):
            if hwnd_value(target.get("hwnd")) != hwnd_value(self.hwnd):
                raise ValueError("音乐助手 ready 目标 HWND 与请求不符")
            if not (valid_pid(target.get("pid")) and target["pid"] == self.pid):
                raise ValueError("音乐助手 ready 目标 PID 与请求不符")
        with self._cond:
            if self.format is not None:
                raise ValueError("音乐助手给出了重复的 ready")
            self.format = {key: record["format"][key] for key in ("encoding", "sampleRate", "channels", "bitsPerSample")
                           if key in record["format"]}
            self.target = target if isinstance(target, dict) else {}
            self._cond.notify_all()

    def _drain_status(self, child):
        missing_protocol = ""
        try:
            reader = io.BufferedReader(child.stderr)
            try:
                while line := reader.readline(MAX_CONTROL_LINE + 1):
                    if len(line) > MAX_CONTROL_LINE:
                        raise ValueError("音乐助手状态行过长")
                    try:
                        record = json.loads(line)
                    except (UnicodeError, ValueError):
                        missing_protocol = (missing_protocol or line.decode("utf-8", "replace").strip())[:512]
                        continue
                    if not isinstance(record, dict):
                        raise ValueError("音乐助手状态记录不是对象")
                    kind = record.get("type")
                    if kind == "ready":
                        self._accept_ready(record)
                    elif kind in ("error", "stopped", "target-exited", "target-window-lost"):
                        detail = ": ".join(str(record[key]) for key in ("stage", "hr", "message", "reason")
                                           if record.get(key))
                        self._fail("音乐助手 %s%s" % (kind, (": " + detail) if detail else ""))
                        return
                    else:
                        raise ValueError("未知的音乐助手状态记录：%r" % (kind,))
            finally:
                reader.detach()
            suffix = (": " + missing_protocol) if missing_protocol else ""
            code = child.poll()
            if code is not None:
                suffix = " (exit %s)%s" % (code, suffix)
            self._fail("音乐助手关闭了状态管道" + suffix)
        except (OSError, ValueError) as error:
            self._fail(str(error))

    def _drain_pcm(self, child):
        try:
            while data := child.stdout.read(65536):
                with self._cond:
                    if self._closed or self._error:
                        return
                    if len(self._pcm) + len(data) > MAX_PCM_BYTES:
                        raise ValueError("音乐助手 PCM 积压超过缓冲上限")
                    self._pcm.extend(data)
                    self.bytes_received += len(data)
                    self.chunks += 1
                    self._cond.notify_all()
            with self._cond:
                self._pcm_eof_at = time.monotonic()
                self._cond.notify_all()
        except (OSError, ValueError) as error:
            self._fail(str(error))

    # ---- 读取 ---------------------------------------------------------
    def read(self, frames):
        """读取正好 frames 个立体声帧；数据不够时按墙上时钟补零（见模块说明）。"""
        frames = max(1, int(frames))
        size = frames * BYTES_PER_FRAME
        duration = frames / float(RATE)
        with self._cond:
            if self._next_chunk_at is None:
                self._next_chunk_at = time.monotonic() + duration
            deadline = self._next_chunk_at + IDLE_GRACE_SEC
            while True:
                self._check_open()
                if self._pcm_eof_at is not None:
                    remaining = self._pcm_eof_at + IDLE_GRACE_SEC - time.monotonic()
                    if remaining <= 0:
                        raise RuntimeError("音乐助手关闭了 PCM 管道")
                else:
                    remaining = deadline - time.monotonic()
                    if len(self._pcm) >= size or remaining <= 0:
                        break
                self._cond.wait(max(0.0, min(remaining, 0.5)))
            available = len(self._pcm) // BYTES_PER_FRAME * BYTES_PER_FRAME
            count = min(available, size)
            if count:
                raw = bytes(self._pcm[:count])
                del self._pcm[:count]
            else:
                raw = b""
            self._next_chunk_at += duration
        padded = raw + bytes(size - count)
        return np.frombuffer(padded, dtype="<i2").reshape(frames, CHANNELS).copy()

    # ---- 收尾 ---------------------------------------------------------
    @staticmethod
    def _reap(child):
        child.stdin.close()
        try:
            child.wait(timeout=0.25)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=0.75)

    @staticmethod
    def _close_outputs(child, readers):
        for thread in readers:
            thread.join(timeout=0.3)
        for pipe in (child.stdout, child.stderr):
            pipe.close()

    def close(self):
        with self._close_lock:
            with self._cond:
                self._closed = True
                self._pcm.clear()
                self._cond.notify_all()
                child = self._child
            if child is not None:
                self._reap(child)
                self._close_outputs(child, self._readers)
                self._child = None

    def status(self):
        return {
            "format": self.format, "target": self.target, "bytes": self.bytes_received,
            "chunks": self.chunks, "error": self._error,
        }
