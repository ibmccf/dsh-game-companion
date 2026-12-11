"""Supervise the native process-loopback helper's binary PCM and NDJSON pipes."""

import io
import json
import re
import subprocess
import threading
import time

RATE = 16000
CHANNELS = 1
BYTES_PER_FRAME = 2
IDLE_GRACE_SEC = 0.10
MAX_PCM_BYTES = RATE * BYTES_PER_FRAME * 3
MAX_CONTROL_LINE = 8192


def hwnd_value(value):
    if isinstance(value, str) and re.fullmatch(r"0x[0-9a-f]{1,16}", value, re.IGNORECASE | re.ASCII):
        return int(value, 16)
    return 0


def valid_pid(value):
    return type(value) is int and 0 < value <= 0xFFFFFFFF


class WindowPcmStream:
    """One capture generation, from one verified HWND/PID, with bounded buffering.

    Independently drain both output pipes: control records cannot be blocked by
    a full PCM pipe, and an idle PCM pipe cannot hide target exit. Stdin stays
    open solely as a liveness lease; the helper cancels on EOF (including if
    Python is killed) and detects broken output pipes too.
    """

    def __init__(self, helper, hwnd, pid, on_failure, dotnet=None):
        self.helper = helper
        self.dotnet = dotnet or "dotnet"
        self.hwnd = hwnd
        self.pid = pid
        self.on_failure = on_failure
        self._cond = threading.Condition()
        self._close_lock = threading.Lock()
        self._child = None
        self._readers = []
        self._closed = False
        self._error = ""
        self._target = None
        self._next_chunk_at = None
        self.first_capture_end_ms = None
        self._pcm = bytearray()
        self._pcm_eof_at = None

    def open(self):
        # Serialize process creation and reaping privately (not under the HTTP
        # state lock), so a stop cannot return leaving a late child alive.
        with self._close_lock:
            with self._cond:
                self._check_open()
            if not self.helper:
                raise RuntimeError("window audio helper is not configured by the Host")
            try:
                child = subprocess.Popen(
                    [self.dotnet, self.helper, "--pcm", "--hwnd", self.hwnd, "--expect-pid", str(self.pid)],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    close_fds=True, bufsize=0, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            except OSError as error:
                raise RuntimeError(
                    f"cannot launch window audio helper with {self.dotnet!r}: {error}"
                ) from error
            self._child = child
            for reader in (self._drain_status, self._drain_pcm):
                thread = threading.Thread(target=reader, args=(child,), daemon=True, name=reader.__name__)
                thread.start()
                self._readers.append(thread)

        with self._cond:
            # start_channel owns the bounded readiness wait and closes this
            # stream on timeout or an explicit stop.
            self._cond.wait_for(lambda: self._target is not None or self._closed or self._error)
            self._check_open()
            return self._target

    def _check_open(self):
        if self._error or self._closed:
            raise RuntimeError(self._error or "capture cancelled")

    def _fail(self, error):
        with self._cond:
            if self._closed or self._error:
                return
            self._error = error
            self._pcm.clear()
            self._cond.notify_all()
        self.on_failure(error)

    def _verified_target(self, record):
        target = record.get("target")
        if not isinstance(target, dict) or hwnd_value(target.get("hwnd")) != hwnd_value(self.hwnd) or not (
            valid_pid(target.get("pid")) and target["pid"] == self.pid
        ):
            raise ValueError("window audio helper ready target did not match the requested HWND/PID")
        fmt = record.get("format")
        if not isinstance(fmt, dict) or fmt.get("encoding") != "pcm_s16le" or any(
            type(fmt.get(key)) is not int or fmt[key] != value
            for key, value in (("sampleRate", RATE), ("channels", CHANNELS), ("bitsPerSample", 16))
        ):
            raise ValueError("window audio helper ready format is not 16 kHz mono PCM16 LE")
        return target

    def _drain_status(self, child):
        missing_protocol = ""
        try:
            # PCM is intentionally unbuffered. Buffer only this control stream
            # so readline doesn't issue a separate pipe read for each byte.
            reader = io.BufferedReader(child.stderr)
            try:
                while line := reader.readline(MAX_CONTROL_LINE + 1):
                    if len(line) > MAX_CONTROL_LINE:
                        raise ValueError("window audio helper status line is too long")
                    try:
                        record = json.loads(line)
                    except (UnicodeError, ValueError):
                        # The dotnet launcher can produce a plain diagnostic
                        # before our helper ever runs; report it on EOF.
                        missing_protocol = (missing_protocol or line.decode("utf-8", "replace").strip())[:512]
                        continue
                    if not isinstance(record, dict):
                        raise ValueError("invalid window audio helper status record")
                    kind = record.get("type")
                    if kind == "ready":
                        target = self._verified_target(record)
                        with self._cond:
                            if self._target is not None:
                                raise ValueError("duplicate window audio helper ready record")
                            self._target = target
                            self._cond.notify_all()
                    elif kind in ("error", "target-exited", "target-window-lost", "stopped"):
                        detail = ": ".join(str(record[key]) for key in ("stage", "hr", "message", "reason")
                                           if record.get(key))
                        self._fail(f"window audio helper {kind}" + (f": {detail}" if detail else ""))
                        return
                    else:
                        raise ValueError("unknown window audio helper status record")
            finally:
                reader.detach()  # close() owns the actual pipe
            suffix = f": {missing_protocol}" if missing_protocol else ""
            code = child.poll()
            if code is not None:
                suffix = f" (exit {code})" + suffix
            self._fail("window audio helper closed its status pipe" + suffix)
        except (OSError, ValueError) as error:
            self._fail(str(error))

    def _drain_pcm(self, child):
        try:
            while data := child.stdout.read(4096):
                with self._cond:
                    if self._closed or self._error:
                        return
                    if len(self._pcm) + len(data) > MAX_PCM_BYTES:
                        raise ValueError("window audio helper PCM backlog exceeded the buffer limit")
                    self._pcm.extend(data)
                    self._cond.notify_all()
            with self._cond:
                self._pcm_eof_at = time.monotonic()
                self._cond.notify_all()
        except (OSError, ValueError) as error:
            self._fail(str(error))

    def read(self, frames, exception_on_overflow=False):
        size = frames * BYTES_PER_FRAME
        duration = frames / RATE
        with self._cond:
            if self._next_chunk_at is None:
                self._next_chunk_at = time.monotonic() + duration
            deadline = self._next_chunk_at + IDLE_GRACE_SEC
            while True:
                self._check_open()
                if self._pcm_eof_at is not None:
                    # Prefer the helper's terminal NDJSON to a generic EOF,
                    # irrespective of which pipe reaches EOF first.
                    remaining = self._pcm_eof_at + IDLE_GRACE_SEC - time.monotonic()
                    if remaining <= 0:
                        raise RuntimeError("window audio helper closed its PCM pipe")
                else:
                    remaining = deadline - time.monotonic()
                    if len(self._pcm) >= size or remaining <= 0:
                        break
                self._cond.wait(remaining)
            # Native retains WASAPI silent packets; it has no frames to send
            # on a fully idle endpoint. Pad missing samples locally only, so
            # VAD can close utterances and the sample clock includes idle time.
            count = min(len(self._pcm) // BYTES_PER_FRAME * BYTES_PER_FRAME, size)
            if self.first_capture_end_ms is None:
                # First real chunk anchors on receipt, just as device reads do;
                # for an idle start, don't include the extra grace in the clock.
                now = time.monotonic()
                delay = max(0, now - self._next_chunk_at) if count < size else 0
                self.first_capture_end_ms = (time.time() - delay) * 1000
            pcm = bytes(self._pcm[:count]) + bytes(size - count)
            del self._pcm[:count]
            self._next_chunk_at += duration
            return pcm

    @staticmethod
    def _reap(child):
        # No writes have ever been attempted on stdin: close cannot flush or
        # block on the helper. Give cooperative EOF cancellation a short grace.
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
        # /channels/stop and the capture worker can close simultaneously. The
        # first caller owns the reap; the other cannot return halfway through.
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
