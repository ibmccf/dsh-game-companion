"""音乐侧车单测：环形缓冲 / 取窗 / 超时丢窗 / epoch 与迟到丢弃 / HTTP 端点。

不需要 torch 与权重：模型层用假编码器注入，window 源用 WAV 文件源替代。
    ml\venv\Scripts\python.exe -m unittest audio.test_music_service -v
"""

import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
import wave

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from music_service import MusicService  # noqa: E402

SERVICE = os.path.join(HERE, "music_service.py")


class FixedEncoder:
    """可用的假编码器：固定向量，不碰 torch。"""
    name = "fake"
    model_hash = "sha256:fake"

    def __init__(self):
        self.calls = 0

    def available(self):
        return True

    def load(self):
        return True

    def embed(self, samples, sr=24000):
        self.calls += 1
        return np.full(768, float(np.abs(samples).mean()), dtype=np.float32)

    def status(self):
        return {"engine": "fake", "ready": True, "error": "", "modelHash": self.model_hash}


class SlowEncoder(FixedEncoder):
    def __init__(self, delay=0.2):
        super().__init__()
        self.delay = float(delay)

    def embed(self, samples, sr=24000):
        time.sleep(self.delay)
        return super().embed(samples, sr=sr)


def write_wav(path, seconds=6.0, rate=48000):
    times = np.arange(int(rate * seconds)) / rate
    signal = 0.2 * np.sin(2 * np.pi * 220 * times) + 0.1 * np.sin(2 * np.pi * 330 * times)
    data = np.repeat((signal * 32767).astype(np.int16)[:, None], 2, axis=1)
    with wave.open(path, "wb") as handle:
        handle.setnchannels(2)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(data.tobytes())
    return path


def wait_for_service(service, timeout=20.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        health = service.health()
        if not health["running"] and health["sourceEnded"]:
            return health
        time.sleep(0.05)
    raise AssertionError("music service did not finish: %s" % json.dumps(service.health(), ensure_ascii=False))


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def call(base, path, payload=None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(base + path, data=data,
                                     method="POST" if data is not None else "GET")
    if data is not None:
        request.add_header("content-type", "application/json")
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.loads(response.read().decode("utf-8"))


class ServiceFileSourceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="music-service-")
        self.addCleanup(self.tmp.cleanup)

    def wav(self, seconds):
        return write_wav(os.path.join(self.tmp.name, "clip-%s.wav" % seconds), seconds=seconds)

    def start_file(self, seconds=6.0, **extra):
        service = MusicService(encoder=FixedEncoder())
        payload = {"source": "file", "path": self.wav(seconds), "pacing": "drain",
                   "windowMs": 5000, "strideMs": 2500}
        payload.update(extra)
        result = service.start(payload)
        self.assertTrue(result["ok"], result)
        self.addCleanup(service.shutdown)
        return service, result

    def test_a_six_second_file_yields_exactly_one_window(self):
        service, result = self.start_file(6.0)
        health = wait_for_service(service)
        self.assertEqual(health["windows"], 1)
        rows = service.events(0)["events"]
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["kind"], "music-shadow")
        self.assertEqual(row["windowStartMs"], 0)
        self.assertEqual(row["windowEndMs"], 5000)
        self.assertEqual(row["mode"], "probe")
        self.assertEqual(row["scores"], {})
        self.assertEqual(row["labels"], [])
        self.assertIn(row["decided"], ("music", "none"))
        self.assertGreater(row["musicPresent"], 0.5)
        self.assertEqual(row["modelHash"], "sha256:fake")
        self.assertEqual(result["labelMapRev"], 1)
        self.assertFalse(health["labelsCalibrated"])
        for key in ("running", "epoch", "queueDepth", "model", "lastError", "frames", "resets"):
            self.assertIn(key, health)

    def test_the_stride_places_later_windows(self):
        service, _result = self.start_file(9.0)
        health = wait_for_service(service)
        self.assertEqual(health["windows"], 2)
        rows = service.events(0)["events"]
        self.assertEqual([row["windowEndMs"] for row in rows], [5000, 7500])

    def test_labels_without_a_calibrated_head_stay_empty(self):
        service, _result = self.start_file(6.0, labels=["electronic", "orchestral"])
        health = wait_for_service(service)
        self.assertEqual(health["labels"], [])
        self.assertEqual(health["requestedLabels"], ["electronic", "orchestral"])
        self.assertFalse(health["labelsCalibrated"])
        self.assertEqual(health["mode"], "probe")
        self.assertIn("标签被忽略", health["lastError"])
        self.assertEqual(service.events(0)["events"][0]["scores"], {})

    def test_labels_accept_a_comma_string_and_drop_empty_entries(self):
        service, _result = self.start_file(6.0, labels="electronic, orchestral ,,")
        health = wait_for_service(service)
        self.assertEqual(health["requestedLabels"], ["electronic", "orchestral"])
        self.assertEqual(health["labels"], [])
        empty = MusicService(encoder=FixedEncoder())
        self.addCleanup(empty.shutdown)
        attacked = empty.start({"source": "file", "path": self.wav(6.0), "pacing": "drain", "labels": ""})
        self.assertTrue(attacked["ok"], attacked)
        self.assertEqual(attacked["requestedLabels"], [])

    def test_events_since_pagination(self):
        service, _result = self.start_file(9.0)
        wait_for_service(service)
        rows = service.events(0)["events"]
        self.assertEqual(len(rows), 2)
        later = service.events(rows[0]["id"])["events"]
        self.assertEqual([row["id"] for row in later], [rows[1]["id"]])

    def test_rejects_an_out_of_range_window_and_a_missing_window_helper(self):
        service = MusicService(encoder=FixedEncoder())
        self.addCleanup(service.shutdown)
        bad_window = service.start({"source": "file", "path": self.wav(6.0), "windowMs": 1200})
        self.assertFalse(bad_window["ok"])
        bad_source = service.start({"source": "window", "hwnd": "0x1A2B", "pid": 42})
        self.assertFalse(bad_source["ok"])
        self.assertIn("helper", bad_source["error"])

    def test_health_reports_the_retained_buffer_and_epoch(self):
        service, result = self.start_file(6.0, pacing="fast")
        wait_for_service(service)
        health = service.health()
        self.assertEqual(health["epoch"], result["epoch"])
        self.assertEqual(health["source"], "file")
        self.assertGreaterEqual(health["frames"], 6 * 48000)
        self.assertEqual(health["lastError"], "")


class DropAndEpochTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="music-drop-")
        self.addCleanup(self.tmp.cleanup)
        self.path = write_wav(os.path.join(self.tmp.name, "clip.wav"), seconds=20.0)

    def start(self, encoder, **extra):
        service = MusicService(encoder=encoder)
        payload = {"source": "file", "path": self.path, "pacing": "fast",
                   "windowMs": 5000, "strideMs": 2500}
        payload.update(extra)
        result = service.start(payload)
        self.assertTrue(result["ok"], result)
        self.addCleanup(service.shutdown)
        return service

    def test_a_slow_inference_drops_windows_instead_of_growing_the_queue(self):
        service = self.start(SlowEncoder(0.2))
        health = wait_for_service(service, timeout=30)
        self.assertGreater(health["drops"], 0)
        self.assertLessEqual(health["queueDepth"], 2)
        self.assertLess(health["windows"], 6)  # 20 s 音频本可出 7 个窗

    def test_a_window_slower_than_the_timeout_is_dropped(self):
        service = self.start(SlowEncoder(0.25), inferTimeoutMs=50)
        health = wait_for_service(service, timeout=30)
        self.assertGreater(health["timeouts"], 0)
        self.assertEqual(health["windows"], 0)
        self.assertEqual(len(service.events(0)["events"]), 0)

    def test_stop_clears_the_queue_and_the_epoch_late_results(self):
        entered = threading.Event()
        release = threading.Event()

        class BlockingEncoder(FixedEncoder):
            def embed(self, samples, sr=24000):
                entered.set()
                release.wait(timeout=10)
                return super().embed(samples, sr=sr)

        service = self.start(BlockingEncoder())
        self.addCleanup(release.set)
        self.assertTrue(entered.wait(timeout=10), "inference did not start")
        previous_epoch = service.health()["epoch"]
        service.stop()
        release.set()
        deadline = time.monotonic() + 5
        health = service.health()
        while health["late"] == 0 and time.monotonic() < deadline:
            time.sleep(0.02)
            health = service.health()
        self.assertGreaterEqual(health["late"], 1)
        self.assertEqual(health["queueDepth"], 0)
        self.assertGreater(health["epoch"], previous_epoch)
        self.assertTrue(health["resets"] >= 1)
        self.assertEqual(len(service.events(0)["events"]), 0)

    def test_restart_clears_the_ring_and_raises_the_epoch(self):
        service = self.start(SlowEncoder(0.0), pacing="drain")
        wait_for_service(service)
        before = service.health()
        self.assertGreaterEqual(before["windows"], 1)
        second = service.start({"source": "file", "path": self.path, "pacing": "drain",
                                "windowMs": 5000, "strideMs": 2500})
        self.assertTrue(second["ok"], second)
        self.assertGreater(second["epoch"], before["epoch"])
        self.assertGreaterEqual(service.health()["resets"], 1)
        self.assertEqual(len(service.events(0)["events"]), 0)


class HttpEndpointTest(unittest.TestCase):
    """真的起一个进程：--model baseline_mfcc 不加载权重，只验证契约端点。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="music-http-")
        self.addCleanup(self.tmp.cleanup)
        self.wav = write_wav(os.path.join(self.tmp.name, "clip.wav"), seconds=6.0)
        self.port = free_port()
        self.child = subprocess.Popen(
            [sys.executable, SERVICE, "--port", str(self.port), "--model", "baseline_mfcc"],
            cwd=HERE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.addCleanup(self.stop_child)
        self.base = "http://127.0.0.1:%d" % self.port
        deadline = time.time() + 20
        while time.time() < deadline:
            if self.child.poll() is not None:
                raise AssertionError("music sidecar exited early: %s"
                                     % self.child.stderr.read().decode("utf-8", "replace")[:500])
            try:
                call(self.base, "/health")
                return
            except OSError:
                time.sleep(0.1)
        raise AssertionError("music sidecar did not start")

    def stop_child(self):
        if self.child.poll() is None:
            try:
                call(self.base, "/shutdown", {})
            except OSError:
                pass
            try:
                self.child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait(timeout=5)
        for stream in (self.child.stdout, self.child.stderr):
            if stream is not None:
                stream.close()

    def wait_for_health(self, predicate, timeout=30):
        deadline = time.time() + timeout
        while time.time() < deadline:
            health = call(self.base, "/health")
            if predicate(health):
                return health
            time.sleep(0.1)
        raise AssertionError("health never matched: %s" % json.dumps(call(self.base, "/health"), ensure_ascii=False))

    def test_health_start_events_stop(self):
        health = call(self.base, "/health")
        self.assertFalse(health["running"])
        self.assertEqual(health["frames"], 0)
        self.assertEqual(health["model"], "baseline_mfcc")
        self.assertFalse(health["labelsCalibrated"])

        started = call(self.base, "/start", {"source": "file", "path": self.wav, "pacing": "drain"})
        self.assertTrue(started["ok"], started)
        self.assertEqual(started["mode"], "probe")
        self.assertFalse(started["labelsCalibrated"])

        health = self.wait_for_health(lambda row: not row["running"] and row["sourceEnded"])
        self.assertEqual(health["windows"], 1)
        events = call(self.base, "/events?since=0")
        self.assertEqual(len(events["events"]), 1)
        self.assertEqual(events["nextId"], 2)
        row = events["events"][0]
        self.assertEqual(row["model"], "baseline_mfcc")
        self.assertEqual(row["labels"], [])
        self.assertEqual(row["scores"], {})

        stopped = call(self.base, "/stop", {})
        self.assertTrue(stopped["ok"])
        after = call(self.base, "/health")
        self.assertFalse(after["running"])
        self.assertGreater(after["resets"], 0)

    def test_a_missing_file_is_a_json_error_not_a_dropped_connection(self):
        started = call(self.base, "/start", {"source": "file", "path": os.path.join(self.tmp.name, "nope.wav")})
        self.assertFalse(started["ok"])
        self.assertIn("不存在", started["error"])
        self.assertEqual(call(self.base, "/health")["frames"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
