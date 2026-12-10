"""Hardware-free checks of ASR lane isolation, metadata and generation safety."""
import threading
import unittest
from time import monotonic, sleep
from unittest.mock import patch

import numpy as np

from asr_runtime import AsrRuntime, CHANNELS, ChannelQueue, QUEUE_CAPACITY, Utterance


CONFIG = {"engine": "dsh-speech", "vadEngine": "energy", "vadHangoverMs": 100}
QUIET = np.zeros(8000, np.float32)
VOICE = np.full(8000, 0.2, np.float32)


def wait_for(predicate):
    deadline = monotonic() + 3
    while monotonic() < deadline:
        result = predicate()
        if result:
            return result
        sleep(0.01)
    raise AssertionError("timed out waiting for ASR worker")


def utter(runtime, channel, start, stream=None):
    runtime.feed(VOICE, channel, stream=stream, capture_end_ms=start + 500)
    runtime.feed(QUIET, channel, stream=stream, capture_end_ms=start + 1000)


class ChannelsTest(unittest.TestCase):
    def setUp(self):
        self.runtime = AsrRuntime()
        self.addCleanup(self.runtime.stop)

    def test_independent_vad_and_capture_positions_for_all_channels(self):
        self.runtime.start(dict(CONFIG, vadPrerollMs=100))
        starts = {channel: 10000 * (i + 1) for i, channel in enumerate(CHANNELS)}
        for channel in CHANNELS:
            self.runtime.feed(QUIET, channel, capture_end_ms=starts[channel] + 500)
        for channel in CHANNELS:
            self.runtime.feed(VOICE, channel, capture_end_ms=starts[channel] + 1000)
        self.assertEqual([], self.runtime.segments_since(0))
        for channel in reversed(CHANNELS):
            self.runtime.feed(QUIET, channel, capture_end_ms=starts[channel] + 1500)
        def all_segments():
            rows = self.runtime.segments_since(0)
            return rows if len(rows) == 3 else None

        rows = wait_for(all_segments)
        self.assertEqual(set(starts), {row["channel"] for row in rows})
        for row in rows:
            start = starts[row["channel"]]
            self.assertEqual((row["t"], row["captureStartMs"], row["captureEndMs"], row["durSec"]),
                             (start + 400, start + 400, start + 1100, 0.7))
        self.assertEqual([1, 2, 3], [row["id"] for row in rows])

    def test_allowlist_does_not_promote_unknown_channels(self):
        self.assertFalse(self.runtime.start(dict(CONFIG, channels=["bogus"]))["ok"])
        self.assertFalse(self.runtime.start(dict(CONFIG, channels="game"))["ok"])
        self.assertTrue(self.runtime.start(dict(CONFIG, channels=["player"]))["ok"])
        for channel in CHANNELS:
            utter(self.runtime, channel, 15000)
        with self.assertRaises(ValueError):
            utter(self.runtime, "GAME", 18000)
        rows = wait_for(lambda: self.runtime.segments_since(0))
        self.assertEqual(["player"], [row["channel"] for row in rows])
        self.assertEqual("", self.runtime.status()["channels"]["game"]["vad"])

    def test_lane_reservation_and_overflow_are_observable(self):
        work = ChannelQueue()
        for i in range(QUEUE_CAPACITY["desktop"] + 5):
            work.put(Utterance("desktop", None, i, i + 1, VOICE))
        work.put(Utterance("game", None, 100, 101, VOICE))
        work.put(Utterance("player", None, 100, 101, VOICE))
        self.assertEqual(5, work.status()["desktop"]["dropped"])
        self.assertEqual(["game", "player", "desktop"], [work.get().channel for _ in range(3)])
        self.assertEqual(6, work.get().start_ms)  # oldest desktop work was shed

    def test_capture_restart_resets_partial_vad_and_rejects_old_feeds(self):
        self.runtime.start(CONFIG)
        old, new = object(), object()
        self.runtime.attach("desktop", old)
        self.runtime.feed(VOICE, "desktop", stream=old, capture_end_ms=15500)
        self.runtime.detach("desktop", old)
        self.runtime.attach("desktop", new)
        self.runtime.feed(QUIET, "desktop", stream=new, capture_end_ms=20500)
        utter(self.runtime, "desktop", 15000, old)
        self.runtime.detach("desktop", old)  # delayed close must not detach new stream
        utter(self.runtime, "desktop", 20500, new)
        rows = wait_for(lambda: self.runtime.segments_since(0))
        self.assertEqual([20500], [row["captureStartMs"] for row in rows])

    def test_stale_worker_cannot_publish_in_new_asr_generation(self):
        entered, release, old_done = threading.Event(), threading.Event(), threading.Event()

        class OldBackend:
            def transcribe(self, pcm):
                entered.set()
                release.wait(3)
                return {"text": "old"}

        class NewBackend:
            def transcribe(self, pcm):
                return {"text": "new", "ms": 15}

        original_worker = self.runtime._worker_loop
        def worker(session):
            try:
                original_worker(session)
            finally:
                if session.config.get("old"):
                    old_done.set()

        with patch.object(self.runtime, "_worker_loop", side_effect=worker), patch(
            "asr_runtime.create_backend", side_effect=[OldBackend(), NewBackend()]
        ):
            try:
                local = dict(CONFIG, engine="fake", filterArtifacts=False)
                self.runtime.start(dict(local, old=True))
                utter(self.runtime, "desktop", 15000)
                self.assertTrue(entered.wait(2))
                self.runtime.stop()
                self.runtime.start(local)
                utter(self.runtime, "desktop", 25000)
                current, = wait_for(lambda: self.runtime.events_since(0))
                release.set()
                self.assertTrue(old_done.wait(2))
                self.assertEqual([current], self.runtime.events_since(0))
                self.assertEqual(("new", "desktop", 25000, 25600, 25000),
                                 tuple(current[key] for key in ("text", "channel", "captureStartMs", "captureEndMs", "t")))

            finally:
                release.set()

    def test_window_rebind_discards_inflight_asr_and_new_event_carries_binding(self):
        entered, release = threading.Event(), threading.Event()
        old, new = object(), object()
        binding = dict(hwnd="0x1234", pid=4321, bindingId="second")

        class Backend:
            calls = 0

            def transcribe(self, pcm):
                self.calls += 1
                if self.calls == 1:
                    entered.set()
                    release.wait(3)
                    return {"text": "retired"}
                return {"text": "current"}

        with patch("asr_runtime.create_backend", return_value=Backend()):
            try:
                self.runtime.start(dict(CONFIG, engine="fake", filterArtifacts=False))
                self.runtime.attach("game", old, binding=dict(binding, bindingId="first"))
                utter(self.runtime, "game", 1000, old)
                self.assertTrue(entered.wait(2))
                self.runtime.detach("game", old)
                self.runtime.attach("game", new, binding=binding)
                utter(self.runtime, "game", 3000, new)
                release.set()
                current, = wait_for(lambda: self.runtime.events_since(0))
                self.assertEqual(("current", "game", 3000), (current["text"], current["channel"], current["t"]))
                self.assertEqual(binding, {key: current[key] for key in binding})
            finally:
                release.set()
