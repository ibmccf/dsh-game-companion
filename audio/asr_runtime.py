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

Tagging and filtering happen on the worker, never on the capture thread: a
tagging pass costs ~0.4 s of CPU for a 7 s utterance, and the audio loop must not
wait for it.
"""

import os
import queue
import statistics
import threading
import time

from asr import create_backend, create_segmenter
from tags import SenseVoiceTagger, is_artifact, prosody, voice_style

MAX_EVENTS = 200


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
        self.config = {}
        self.events = []
        self.next_id = 1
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
            self.error = ""
            self.vad_note = ""
            self.loading = True
            self.running = True
            self.events = []
            self.next_id = 1
            self.transcribed = 0
            self.artifacts = 0
            self.last_artifact = ""
            self.queue = queue.Queue(maxsize=32)
            segmenter, note = create_segmenter(config)
            self.segmenter = segmenter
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
            self.tagger = None
            self.queue = None
            self.backend = None
            self.loading = False
        if worker is not None and worker.is_alive() and worker is not threading.current_thread():
            worker.join(timeout=2.0)
        return {"ok": True}

    # ---- capture side ----------------------------------------------------
    def feed(self, pcm):
        """Feed one 16 kHz float32 block; enqueues completed utterances."""
        segmenter = self.segmenter
        queue_ref = self.queue
        if segmenter is None or queue_ref is None or not self.running:
            return
        for utterance in segmenter.feed(pcm):
            if utterance.size < 1600:  # < 0.1 s, not speech
                continue
            item = (time.time() - utterance.size / 16000.0, utterance)
            try:
                queue_ref.put_nowait(item)
            except queue.Full:
                pass

    # ---- worker ----------------------------------------------------------
    def _build_tagger(self):
        """Load the emotion tagger when one is configured; failure is not fatal."""
        if not self.config.get("tags"):
            return None
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        model_dir = str(self.config.get("tagModel") or "").strip()
        if model_dir == "":
            model_dir = os.path.join(root, "asr", "models", "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17")
        return SenseVoiceTagger(model_dir, num_threads=int(self.config.get("tagThreads") or 2))

    def _worker_loop(self):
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
                started_at, pcm = queue_ref.get(timeout=1.0)
            except queue.Empty:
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

    # ---- plugin side -----------------------------------------------------
    def status(self):
        with self.lock:
            tagger = self.tagger
            return {
                "running": self.running,
                "loading": self.loading,
                "engine": self.engine,
                "device": self.config.get("device", ""),
                "model": self.config.get("model", ""),
                "vad": self.vad_engine,
                "vadNote": self.vad_note,
                "error": self.error,
                "transcribed": self.transcribed,
                "artifacts": self.artifacts,
                "lastArtifact": self.last_artifact,
                "lastMs": self.last_ms,
                "events": len(self.events),
                "tags": tagger.status() if tagger is not None else {"engine": "off", "ready": False},
            }

    def events_since(self, since):
        with self.lock:
            return [event for event in self.events if event["id"] > since]
