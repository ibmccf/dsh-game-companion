"""
Runtime wrapper around a pluggable ASR backend.

Responsibilities:
  - own the VAD segmenter (Silero when its model is present, energy otherwise)
    and a transcription worker thread
  - accept 16 kHz float32 blocks from the capture loop and enqueue utterances
  - tag each finished utterance: emotion, acoustic event, delivery
  - drop transcripts that the model invented out of music or noise
  - keep a small ring of timestamped events for the plugin to poll
  - report loading / ready / error state without blocking capture

One engine is special: `dsh-speech` does not transcribe here at all. The worker
cuts and tags each utterance exactly as usual, then parks the 16 kHz mono PCM16
WAV in a short ring (`segments_since`). The plugin host polls it, calls the Host's
own SenseVoice service, and feeds the text into the same timeline. That keeps the
model, the worker and the download shared with DSH voice input instead of a
second copy of SenseVoice in this plugin.

Tagging and filtering happen on the worker, never on the capture thread: a
tagging pass costs ~0.4 s of CPU for a 7 s utterance, and the audio loop must not
wait for it.
"""

import numpy as np
import base64
import os
import heapq
import queue
import statistics
import threading
import time

from asr import create_backend, create_segmenter, pcm_to_wav_bytes
from tags import SenseVoiceTagger, is_artifact, prosody, voice_style

MAX_EVENTS = 200
# Deferred WAVs are ~32 KB/s; 32 of them is a few MB, enough for a host that
# polls once a second and transcribes each line in well under a second.
MAX_SEGMENTS = 32
# One poll returns at most this many, so a stalled host cannot pull a huge body.
SEGMENTS_PER_POLL = 6
# Upper bound for the base64 payload of one poll response (~1 MB of text).
SEGMENT_PAYLOAD_BUDGET = 1_400_000


# --- channel-aware work queue (A1) ---------------------------------------
# One worker keeps the CPU budget (a single stream already runs ~9x real time),
# but the three capture channels must not be served in arrival order: a game
# line decides what the companion says, a desktop notification does not. So the
# queue is a small priority heap: game > player > desktop, FIFO inside a level.
CHANNELS = ("game", "player", "desktop")
DEFAULT_CHANNEL = "game"
CHANNEL_PRIORITY = {"game": 0, "player": 1, "desktop": 2}


def channel_name(value):
    """Normalise a label; anything unknown is game, matching the old default."""
    name = str(value or "").strip().lower()
    return name if name in CHANNEL_PRIORITY else DEFAULT_CHANNEL


class ChannelQueue:
    """A queue.Queue work-alike ordered by channel priority, then arrival."""

    def __init__(self, maxsize=32):
        self.maxsize = maxsize
        self._heap = []
        self._seq = 0
        self._cond = threading.Condition()

    def put_nowait(self, item):
        channel, started_at, pcm = item
        with self._cond:
            if len(self._heap) >= self.maxsize:
                raise queue.Full
            self._seq += 1
            heapq.heappush(
                self._heap,
                (CHANNEL_PRIORITY.get(channel, CHANNEL_PRIORITY[DEFAULT_CHANNEL]), self._seq, channel, started_at, pcm),
            )
            self._cond.notify()

    def get(self, timeout=None):
        deadline = None if timeout is None else time.time() + float(timeout)
        with self._cond:
            while not self._heap:
                remaining = None if deadline is None else deadline - time.time()
                if remaining is not None and remaining <= 0:
                    raise queue.Empty
                self._cond.wait(remaining)
            priority, seq, channel, started_at, pcm = heapq.heappop(self._heap)
            return channel, started_at, pcm

    def qsize(self):
        with self._cond:
            return len(self._heap)

    def empty(self):
        return self.qsize() == 0


class AsrRuntime:
    def __init__(self):
        self.lock = threading.Lock()
        self.backend = None
        self.segmenter = None
        self.tagger = None
        self.queue = None
        self.worker = None
        self.running = False
        self.loading = False
        self.error = ""
        self.vad_note = ""
        self.vad_engine = ""
        self.engine = ""
        self.deferred = False
        self.config = {}
        self.events = []
        self.next_id = 1
        self.segments = []
        self.segments_next_id = 1
        self.segmented = 0
        self.transcribed = 0
        self.artifacts = 0
        self.last_artifact = ""
        self.last_ms = 0
        # Recent utterance loudness, so "shouted" means loud *for this mix*
        # rather than loud against a fixed number.
        self.recent_db = []

    # ---- lifecycle -------------------------------------------------------
    def start(self, config):
        """Start a transcription session; model loading happens on the worker."""
        self.stop()
        engine = str(config.get("engine") or "").lower()
        if engine in ("", "off", "none"):
            return {"ok": True, "engine": "off"}
        with self.lock:
            self.config = dict(config)
            self.engine = engine
            self.deferred = engine == "dsh-speech"
            self.error = ""
            self.vad_note = ""
            self.loading = True
            self.running = True
            self.events = []
            self.next_id = 1
            self.segments = []
            self.segments_next_id = 1
            self.segmented = 0
            self.transcribed = 0
            self.artifacts = 0
            self.last_artifact = ""
            self.queue = ChannelQueue(maxsize=32)
            segmenter, note = create_segmenter(config)
            # One segmenter per channel: a single VAD cannot keep two devices
            # apart, so mixing them would invent dialogue nobody spoke. The
            # game channel keeps the instance created here (the common case);
            # others are built on first use so an unused channel costs nothing.
            self.segmenter = segmenter
            self.segmenters = {DEFAULT_CHANNEL: segmenter}
            # Pre-roll ring per channel: the segmenter trims the first few
            # phonemes of a loud line, so the audio *before* the current block
            # is kept and prepended when an utterance comes back. Off by default.
            self.preroll = {}
            self.vad_engine = getattr(segmenter, "name", "energy")
            self.vad_note = note
            self.worker = threading.Thread(target=self._worker_loop, daemon=True)
            self.worker.start()
        return {"ok": True, "engine": engine, "loading": True, "vad": self.vad_engine}

    def stop(self):
        with self.lock:
            self.running = False
            worker = self.worker
            self.worker = None
            self.segmenter = None
            self.segmenters = {}
            self.preroll = {}
            self.tagger = None
            self.queue = None
            self.backend = None
            self.loading = False
            self.deferred = False
            self.segments = []
        if worker is not None and worker.is_alive() and worker is not threading.current_thread():
            worker.join(timeout=2.0)
        return {"ok": True}

    # ---- capture side ----------------------------------------------------
    def feed(self, pcm, channel=DEFAULT_CHANNEL):
        """Feed one 16 kHz float32 block; enqueues completed utterances.

        `channel` travels with the utterance so a finished line can still say
        where it came from after the worker picked it up.
        """
        queue_ref = self.queue
        segmenter = self._segmenter_for(channel_name(channel))
        if segmenter is None or queue_ref is None or not self.running:
            return
        samples = int(self.config.get("vadPrerollMs") or 0) * 16
        previous = self._take_preroll(channel_name(channel), pcm, samples) if samples > 0 else None
        for utterance in segmenter.feed(pcm):
            if utterance.size < 1600:  # < 0.1 s, not speech
                continue
            audio = utterance
            if previous is not None and previous.size > 0:
                audio = np.concatenate([previous, np.asarray(utterance, dtype=np.float32)])
            item = (channel_name(channel), time.time() - audio.size / 16000.0, audio)
            try:
                queue_ref.put_nowait(item)
            except queue.Full:
                pass

    def _take_preroll(self, name, pcm, samples):
        """Return the audio before this block, then remember the newest window."""
        if samples <= 0:
            return None
        ring = getattr(self, "preroll", None)
        if ring is None:
            ring = {}
            self.preroll = ring
        buf = ring.get(name)
        if buf is None:
            buf = np.zeros(0, dtype=np.float32)
        previous = buf
        merged = np.concatenate([buf, pcm]) if buf.size else np.asarray(pcm, dtype=np.float32)
        ring[name] = merged[-samples:].copy()
        return previous

    def _segmenter_for(self, channel):
        """Return the segmenter for one channel, creating it on first use."""
        name = channel_name(channel)
        current = getattr(self, "segmenters", None)
        if current is None:
            current = {}
            self.segmenters = current
        segmenter = current.get(name)
        if segmenter is not None:
            return segmenter
        built, note = create_segmenter(self.config)
        current[name] = built
        self.vad_note = note or self.vad_note
        return built

    # ---- worker ----------------------------------------------------------
    def _build_tagger(self):
        """Load the emotion tagger when one is configured; failure is not fatal."""
        if not self.config.get("tags"):
            return None
        # A dsh-speech profile may run in the OCR venv, which has no sherpa_onnx:
        # the command still transcribes (the Host does it), it just carries no
        # emotion. Report that instead of letting the worker thread die.
        try:
            root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
            model_dir = str(self.config.get("tagModel") or "").strip()
            if model_dir == "":
                model_dir = os.path.join(root, "asr", "models", "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17")
            return SenseVoiceTagger(model_dir, num_threads=int(self.config.get("tagThreads") or 2))
        except Exception as exc:  # noqa: BLE001 - tags are optional by design
            self.error = f"tags: {exc}"
            return None

    def _worker_loop(self):
        deferred = self.deferred
        backend = None
        if not deferred:
            try:
                backend = create_backend(self.config)
            except Exception as exc:  # noqa: BLE001 - surfaced through status
                with self.lock:
                    self.error = str(exc)
                    self.running = False
                    self.loading = False
                return
        tagger = self._build_tagger()
        with self.lock:
            self.backend = backend
            self.tagger = tagger
            self.loading = False
            if tagger is not None and tagger.error:
                # A missing model must not stop transcription; it just means the
                # events carry no emotion until the weights are installed.
                self.error = f"tags: {tagger.error}"
        while True:
            with self.lock:
                running = self.running
                queue_ref = self.queue
            if not running or queue_ref is None:
                return
            try:
                channel, started_at, pcm = queue_ref.get(timeout=1.0)
            except queue.Empty:
                continue
            if deferred:
                # dsh-speech: no model here. Park the WAV for the plugin host.
                self._emit_segment(started_at, pcm, tagger, channel)
                continue
            try:
                result = backend.transcribe(pcm)
            except Exception as exc:  # noqa: BLE001 - one bad utterance must not stop the channel
                with self.lock:
                    self.error = str(exc)
                continue
            text = (result.get("text") or "").strip()
            dur_sec = round(pcm.size / 16000.0, 2)
            if text == "":
                continue
            # Whisper writes sentences out of music and hiss. Those are dropped
            # here, before they can become a "line of dialogue" in the timeline.
            if self.config.get("filterArtifacts", True) and is_artifact(text, dur_sec):
                with self.lock:
                    self.artifacts += 1
                    self.last_artifact = text[:80]
                continue
            features = prosody(pcm)
            baseline = statistics.median(self.recent_db[-12:]) if len(self.recent_db) >= 3 else None
            event = {
                "id": 0,
                "t": int(started_at * 1000),
                "durSec": dur_sec,
                "text": text,
                "channel": channel,
                "language": result.get("language") or "",
                "ms": int(result.get("ms") or 0),
                "db": features["db"],
                "style": voice_style(features, dur_sec, baseline),
            }
            if "confidence" in result:
                event["confidence"] = float(result.get("confidence", 0.0) or 0.0)
            # Only real speech updates the baseline; a hallucination that slipped
            # through must not move what counts as "normal loudness".
            self.recent_db.append(features["db"])
            if len(self.recent_db) > 12:
                self.recent_db = self.recent_db[-12:]
            if tagger is not None and tagger.available() and dur_sec >= 1.0:
                # Under a second there is not enough evidence for an emotion;
                # the guide is explicit that a 200 ms "啊" decides nothing.
                tags = tagger.tag(pcm)
                if tags:
                    event["emotion"] = tags.get("emotion", "unknown")
                    event["emotionEvent"] = tags.get("event", "unknown")
                    event["tagLanguage"] = tags.get("language", "")
            with self.lock:
                self.last_ms = event["ms"]
                event["id"] = self.next_id
                self.next_id += 1
                self.transcribed += 1
                self.events.append(event)
                if len(self.events) > MAX_EVENTS:
                    self.events = self.events[-MAX_EVENTS:]

    # ---- deferred (dsh-speech) -------------------------------------------
    def _emit_segment(self, started_at, pcm, tagger, channel=DEFAULT_CHANNEL):
        """Queue one utterance as WAV + acoustic tags for the plugin host."""
        dur_sec = round(pcm.size / 16000.0, 2)
        features = prosody(pcm)
        baseline = statistics.median(self.recent_db[-12:]) if len(self.recent_db) >= 3 else None
        segment = {
            "id": 0,
            "t": int(started_at * 1000),
            "durSec": dur_sec,
            "channel": channel_name(channel),
            "wav": base64.b64encode(pcm_to_wav_bytes(pcm)).decode("ascii"),
            "db": features["db"],
            "style": voice_style(features, dur_sec, baseline),
        }
        self.recent_db.append(features["db"])
        if len(self.recent_db) > 12:
            self.recent_db = self.recent_db[-12:]
        if tagger is not None and tagger.available() and dur_sec >= 1.0:
            # Same rule as the text path: under a second there is no evidence
            # for an emotion, so the segment goes out without one.
            tags = tagger.tag(pcm)
            if tags:
                segment["emotion"] = tags.get("emotion", "unknown")
                segment["emotionEvent"] = tags.get("event", "unknown")
                segment["tagLanguage"] = tags.get("language", "")
        with self.lock:
            segment["id"] = self.segments_next_id
            self.segments_next_id += 1
            self.segmented += 1
            self.segments.append(segment)
            if len(self.segments) > MAX_SEGMENTS:
                self.segments = self.segments[-MAX_SEGMENTS:]

    # ---- plugin side -----------------------------------------------------
    def status(self):
        with self.lock:
            tagger = self.tagger
            return {
                "running": self.running,
                "loading": self.loading,
                "engine": self.engine,
                "deferred": self.deferred,
                "device": "host" if self.deferred else self.config.get("device", ""),
                "model": "sensevoice-local" if self.deferred else self.config.get("model", ""),
                "vad": self.vad_engine,
                "vadNote": self.vad_note,
                "error": self.error,
                "transcribed": self.segmented if self.deferred else self.transcribed,
                "segments": len(self.segments),
                "artifacts": self.artifacts,
                "lastArtifact": self.last_artifact,
                "lastMs": self.last_ms,
                "events": len(self.events),
                "tags": tagger.status() if tagger is not None else {"engine": "off", "ready": False},
            }

    def events_since(self, since):
        with self.lock:
            return [event for event in self.events if event["id"] > since]

    def segments_since(self, since):
        """Deferred WAV segments newer than `since` (oldest first, bounded)."""
        with self.lock:
            pending = [segment for segment in self.segments if segment["id"] > since]
        picked = []
        budget = SEGMENT_PAYLOAD_BUDGET
        for segment in pending:
            if len(picked) >= SEGMENTS_PER_POLL:
                break
            # Base64 WAVs are large (~0.25 MB for a 12 s line); a stalled host
            # must not pull an unbounded body in one response.
            size = len(segment["wav"])
            if picked and size > budget:
                break
            picked.append(segment)
            budget -= size
        return picked
