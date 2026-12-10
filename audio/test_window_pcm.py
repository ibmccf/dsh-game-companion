"""Exercise window process transport and HTTP routing without audio hardware."""

import io
import json
import queue
import subprocess
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import numpy as np

import service
import window_pcm
from test_channels import call

HWND, PID, DLL = "0x00abc", 4321, r"C:\Host Audio\WindowAudioProbe.dll"
BINDING = dict(hwnd=HWND, pid=PID, bindingId="first-binding")
REQUEST = dict(channel="game", source="window", enabled=True, **BINDING)
READY = dict(type="ready", target=dict(hwnd="0xABC", pid=PID, processName="fixture.exe"),
             format=dict(encoding="pcm_s16le", sampleRate=16000, channels=1, bitsPerSample=16))
FRAMES = service.SAMPLE_RATE * service.CHUNK_MS // 1000
TONE = (np.sin(np.arange(FRAMES) * (2 * np.pi * 440 / service.SAMPLE_RATE)) * 16384).astype("<i2").tobytes()


def eventually(predicate, timeout=3):
    deadline = time.monotonic() + timeout
    while True:
        result = predicate()
        if result:
            return result
        if time.monotonic() >= deadline:
            raise AssertionError("condition did not become true")
        time.sleep(0.005)


class Pipe(io.RawIOBase):
    """A byte pipe that can split samples and stay idle until its peer exits."""

    def __init__(self):
        super().__init__()
        self.pending = queue.Queue()
        self.buffer = b""
        self.eof = False

    def readable(self):
        return True

    def readinto(self, dest):
        if not self.buffer and not self.eof:
            self.buffer = self.pending.get()
            self.eof = not self.buffer
        size = min(len(dest), len(self.buffer))
        dest[:size] = self.buffer[:size]
        self.buffer = self.buffer[size:]
        return size

    def push(self, data):
        self.pending.put(data)


class Lease(io.BytesIO):
    def __init__(self, close_peer):
        super().__init__()
        self.close_peer = close_peer

    def close(self):
        if not self.closed and self.close_peer is not None:
            self.close_peer()
        super().close()


class FakeChild:
    def __init__(self, *, graceful=True):
        self.stdout = Pipe()
        self.stderr = Pipe()
        self.stdin = Lease(self.finish if graceful else None)
        self.done = threading.Event()
        self.code = None
        self.killed = False
        self.reaped = False

    def status(self, record):
        self.stderr.push((json.dumps(record) + "\n").encode())

    def finish(self, code=0):
        if not self.done.is_set():
            self.code = code
            self.stdout.push(b"")
            self.stderr.push(b"")
            self.done.set()

    def poll(self):
        return self.code

    def wait(self, timeout):
        if not self.done.wait(timeout):
            raise subprocess.TimeoutExpired("fixture", timeout)
        self.reaped = True
        return self.code

    def kill(self):
        self.killed = True
        self.finish(1)


class StreamTest(unittest.TestCase):
    def test_raw_short_reads_and_idle_padding_without_wav(self):
        child = FakeChild()
        child.status(READY)
        stream = window_pcm.WindowPcmStream(DLL, HWND, PID, lambda error: None)
        self.addCleanup(stream.close)
        with patch.object(window_pcm.subprocess, "Popen", return_value=child):
            self.assertEqual("fixture.exe", stream.open()["processName"])
        child.stdout.push(TONE[:1])
        child.stdout.push(TONE[1:511])
        child.stdout.push(TONE[511:])
        self.assertEqual(TONE, stream.read(FRAMES))
        self.assertEqual(bytes(FRAMES * 2), stream.read(FRAMES))
        stream.close()
        self.assertTrue(child.reaped)
        self.assertFalse(child.killed)


class HttpWindowTest(unittest.TestCase):
    def setUp(self):
        self.server = service.ThreadingHTTPServer(("127.0.0.1", 0), service.Handler)
        self.server.window_audio_helper = DLL
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.close_service)

    def close_service(self):
        service.stop_all_channels()
        service.ASR.stop()
        self.server.shutdown()
        self.thread.join(2)
        self.server.server_close()
        with service.STATE_LOCK:
            service.CHANNELS.clear()

    def request(self, route, payload=None, headers=None):
        status, body = call(self.base, route, payload, headers=headers)
        self.assertEqual(200, status)
        return body

    def start(self, payload=None):
        return self.request("/channels/start", REQUEST if payload is None else payload)["results"][0]

    def route(self, name="game"):
        return next((row for row in self.request("/health")["channels"] if row["channel"] == name), {})

    def test_requests_fail_closed_without_valid_window_or_host_helper(self):
        self.server.window_audio_helper = None
        with patch.object(window_pcm.subprocess, "Popen") as spawn:
            invalid = [dict(REQUEST, source=source) for source in ("loopback", "default", "1", " window ")]
            invalid += [dict(REQUEST, enabled=flag) for flag in (1, False, None)]
            invalid += [dict(REQUEST, hwnd=hwnd) for hwnd in ("0x0", "abc", "0x 1", "0x1\n", 1, None)]
            invalid += [dict(REQUEST, pid=pid) for pid in (False, 0, -1, "4321", 4321.0, 1 << 32)]
            invalid += [dict(REQUEST, bindingId=value) for value in (4, "", "a" * 129)]
            for request in invalid:
                with self.subTest(request=request):
                    result = self.start(request)
                    self.assertFalse(result["ok"])
                    self.assertEqual("error", result["phase"])
            result = self.start(dict(REQUEST, window_audio_helper="from-http.dll", dll="from-http.dll"))
            self.assertIn("not configured by the Host", result["error"])
            self.assertIn("not configured by the Host", self.route()["lastError"])
            self.assertEqual("error", self.route()["phase"])
            spawn.assert_not_called()

    def test_native_token_is_checked_before_spawn_but_not_required_for_desktop(self):
        self.server.window_audio_token = b"test-secret"
        child = FakeChild()
        child.status(READY)
        with patch.object(window_pcm.subprocess, "Popen", return_value=child) as spawn:
            self.assertIn("not authorized", self.start()["error"])
            rejected, = self.request("/channels/start", REQUEST, headers={
                "x-fgc-window-audio-token": "wrong"
            })["results"]
            self.assertIn("not authorized", rejected["error"])
            spawn.assert_not_called()
            result, = self.request("/channels/start", REQUEST, headers={
                "x-fgc-window-audio-token": "test-secret"
            })["results"]
            self.assertTrue(result["ok"])
            spawn.assert_called_once()
        self.assertTrue(self.start(dict(channel="desktop", source="synthetic"))["ok"])

    def test_ready_live_pcm_events_and_idle_asr_use_binding_then_target_exit_clears_rows(self):
        child = FakeChild()
        child.status(READY)
        self.request("/asr/start", {"engine": "dsh-speech", "vadEngine": "energy", "channels": ["game"],
                                    "vadHangoverMs": 100})
        with patch.object(window_pcm.subprocess, "Popen", return_value=child) as spawn:
            result = self.start({"channels": [dict(REQUEST, dll="not-trusted.dll")]})
            spawn.assert_called_once()
            self.assertEqual(["dotnet", DLL, "--pcm", "--hwnd", HWND, "--expect-pid", str(PID)], spawn.call_args.args[0])
            self.assertTrue(spawn.call_args.kwargs["close_fds"])
            self.assertEqual(subprocess.PIPE, spawn.call_args.kwargs["stdin"])
        self.assertTrue(result["ok"])
        self.assertEqual("running", result["phase"])
        self.assertEqual("fixture.exe", result["device"]["name"])
        self.assert_binding(result)
        self.assert_binding(self.route())
        # Voice followed by no PCM at all, emulating an inactive WASAPI endpoint.
        child.stdout.push(TONE * 10)
        segment = eventually(lambda: self.request("/asr/segments")["segments"])[0]
        self.assert_binding(segment)
        self.assertGreater(segment["captureEndMs"], segment["captureStartMs"])
        events = self.request("/events")["events"]
        self.assertTrue(events)
        for event in events:
            self.assert_binding(event)
        self.assert_binding(self.request("/level")["level"])
        self.assertTrue(any(event["db"] > -30 for event in events))

        # Simulate stdout EOF arriving before the terminal stderr row.
        child.stdout.push(b"")
        child.status(dict(type="target-window-lost", target=READY["target"]))
        child.finish()
        route = eventually(lambda: (row if (row := self.route()).get("phase") == "error" else None))
        self.assertIn("target-window-lost", route["lastError"])
        self.assertFalse(route["running"])
        self.assertIsNone(route["level"])
        self.assertEqual([], self.request("/events")["events"])
        self.assertEqual([], self.request("/asr/segments")["segments"])
        eventually(lambda: child.reaped)

    def assert_binding(self, row):
        self.assertEqual(BINDING, {key: row[key] for key in BINDING})

    def test_invalid_ready_or_failed_start_never_publishes_or_opens_other_device(self):
        failures = [
            (dict(READY, target=dict(hwnd=HWND, pid=PID + 1)), "did not match"),
            (dict(READY, target=dict(hwnd="0xabd", pid=PID)), "did not match"),
            (dict(READY, format=dict(READY["format"], channels=2)), "not 16 kHz mono PCM16 LE"),
            (dict(type="error", stage="activate", hr="0x80070057", message="WASAPI refused"),
             "activate: 0x80070057: WASAPI refused"),
        ]
        for record, reason in failures:
            with self.subTest(record=record):
                child = FakeChild()
                child.stdout.push(TONE * 10)
                child.status(record)
                with patch.object(window_pcm.subprocess, "Popen", return_value=child):
                    result = self.start()
                self.assertFalse(result["ok"])
                self.assertIn(reason, result["error"])
                self.assertTrue(child.reaped)
                self.assertFalse(self.route()["running"])
                self.assertEqual([], self.request("/events")["events"])

    def test_bounded_ready_timeout_kills_reaps_and_reports_failure(self):
        child = FakeChild(graceful=False)
        with patch.object(window_pcm.subprocess, "Popen", return_value=child), patch.object(service, "WINDOW_READY_SEC", 0.1):
            result = self.start()
        self.assertIn("ready timed out", result["error"])
        self.assertTrue(child.killed and child.reaped)
        self.assertTrue(child.stdin.closed and child.stdout.closed and child.stderr.closed)

    def test_stop_during_ready_wait_and_rebind_cannot_leak_old_pcm(self):
        old, new = FakeChild(graceful=False), FakeChild()
        new.status(READY)
        second = dict(REQUEST, bindingId="second-binding")
        self.assertTrue(self.request("/asr/start", {"engine": "dsh-speech", "vadEngine": "energy",
                                                    "channels": ["game", "desktop"], "vadHangoverMs": 100})["ok"])
        self.assertTrue(self.start(dict(channel="desktop", source="synthetic", enabled=True))["ok"])
        with patch.object(window_pcm.subprocess, "Popen", side_effect=[old, new]), ThreadPoolExecutor() as pool:
            pending = pool.submit(self.start)
            eventually(lambda: self.route().get("phase") == "starting")
            old.stdout.push(TONE * 10)  # without a verified ready this must not feed ASR
            self.assertFalse(self.request("/level")["running"])
            self.assertTrue(self.request("/channels/stop", {"channels": ["game"]})["ok"])
            self.assertTrue(old.reaped)
            self.assertEqual("capture cancelled", pending.result(timeout=3)["error"])
            self.assertTrue(self.route("desktop")["running"])
            self.assertEqual("second-binding", self.start(second)["bindingId"])
        new.stdout.push(TONE * 10)
        segment = eventually(lambda: next((row for row in self.request("/asr/segments")["segments"]
                                            if row["channel"] == "game"), None))
        self.assertEqual("second-binding", segment["bindingId"])
        self.assertTrue(self.route("desktop")["running"])
        self.assertTrue(self.request("/channels/stop", {"channels": ["game"]})["ok"])
        self.assertTrue(new.reaped)
        self.assertFalse(new.killed)
        self.assertEqual("stopped", self.route()["phase"])

    def test_backpressure_fails_closed_and_reaps(self):
        child = FakeChild()
        with patch.object(window_pcm.subprocess, "Popen", return_value=child), ThreadPoolExecutor() as pool:
            pending = pool.submit(self.start)
            eventually(lambda: self.route().get("phase") == "starting")
            child.stdout.push(b"x" * (window_pcm.MAX_PCM_BYTES + 4096))
            result = pending.result(timeout=3)
        self.assertIn("PCM backlog exceeded", result["error"])
        self.assertTrue(child.reaped)


if __name__ == "__main__":
    unittest.main()
