"""
Runtime wrapper around a pluggable ASR backend.

Responsibilities:
  - own the VAD segmenter and a transcription worker thread
  - accept 16 kHz float32 blocks from the capture loop and enqueue utterances
  - keep a small ring of timestamped transcript events for the plugin to poll
  - report loading / ready / error state without blocking capture
"""

import queue
import threading
import time

from asr import Segmenter, create_backend

MAX_EVENTS = 200


class AsrRuntime:
    def __init__(self):
        self.lock = threading.Lock()
        self.backend = None
        self.segmenter = None
        self.queue = None
        self.worker = None
        self.running = False
        self.loading = False
        self.error = ""
        self.engine = ""
        self.config = {}
        self.events = []
        self.next_id = 1
        self.transcribed = 0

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
            self.loading = True
            self.running = True
            self.events = []
            self.next_id = 1
            self.transcribed = 0
            self.queue = queue.Queue(maxsize=32)
            self.segmenter = Segmenter(
                threshold_db=float(config.get("vadThreshold") or -38.0),
                hangover_ms=int(config.get("vadHangoverMs") or 450),
            )
            self.worker = threading.Thread(target=self._worker_loop, daemon=True)
            self.worker.start()
        return {"ok": True, "engine": engine, "loading": True}

    def stop(self):
        with self.lock:
            self.running = False
            worker = self.worker
            self.worker = None
            self.segmenter = None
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

    def _worker_loop(self):
        try:
            backend = create_backend(self.config)
        except Exception as exc:  # noqa: BLE001 - surfaced through status
            with self.lock:
                self.error = str(exc)
                self.running = False
                self.loading = False
            return
        with self.lock:
            self.backend = backend
            self.loading = False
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
            if text == "":
                continue
            event = {
                "id": 0,
                "t": int(started_at * 1000),
                "durSec": round(pcm.size / 16000.0, 2),
                "text": text,
                "language": result.get("language") or "",
                "ms": int(result.get("ms") or 0),
            }
            with self.lock:
                event["id"] = self.next_id
                self.next_id += 1
                self.transcribed += 1
                self.events.append(event)
                if len(self.events) > MAX_EVENTS:
                    self.events = self.events[-MAX_EVENTS:]

    # ---- plugin side -----------------------------------------------------
    def status(self):
        with self.lock:
            return {
                "running": self.running,
                "loading": self.loading,
                "engine": self.engine,
                "device": self.config.get("device", ""),
                "model": self.config.get("model", ""),
                "error": self.error,
                "transcribed": self.transcribed,
                "events": len(self.events),
            }

    def events_since(self, since):
        with self.lock:
            return [event for event in self.events if event["id"] > since]
