"""Channel-local VAD with one ASR worker and bounded, isolated queues.

Local engines emit text; dsh-speech, deepseek-asr and qwen-cloud emit timestamped
WAVs for Host transcription. No cloud credentials are needed on this side of the
API.
"""

import base64
import os
import queue
import statistics
import threading
import time
from collections import deque
from typing import NamedTuple

import numpy as np

from asr import SAMPLE_RATE, create_backend, create_segmenter, pcm_to_wav_bytes
from tags import SenseVoiceTagger, is_artifact, prosody, voice_style

CHANNELS = ("game", "player", "desktop")
DEFAULT_CHANNEL = "game"
QUEUE_CAPACITY = {"game": 16, "player": 8, "desktop": 8}
MAX_EVENTS = 200
MAX_SEGMENTS = 32
SEGMENTS_PER_POLL = 6
SEGMENT_PAYLOAD_BUDGET = 1_400_000


def channel_name(value):
    if not isinstance(value, str) or value not in CHANNELS:
        raise ValueError(f"unknown channel: {value!r}")
    return value


class Utterance(NamedTuple):
    channel: str
    stream: object
    start_ms: int
    end_ms: int
    pcm: np.ndarray


class ChannelQueue:
    """Reserved space and FIFO per channel; one turn per nonempty lane."""

    def __init__(self):
        self.lanes = {name: deque() for name in CHANNELS}
        self.dropped = dict.fromkeys(CHANNELS, 0)
        self.turn = 0
        self.closed = False
        self.cond = threading.Condition()

    def put(self, item):
        with self.cond:
            if self.closed:
                return
            lane = self.lanes[item.channel]
            if len(lane) == QUEUE_CAPACITY[item.channel]:
                lane.popleft()
                self.dropped[item.channel] += 1
            lane.append(item)
            self.cond.notify()

    def get(self):
        with self.cond:
            self.cond.wait_for(lambda: self.closed or any(self.lanes.values()))
            if self.closed:
                raise queue.Empty
            for _ in CHANNELS:
                lane = self.lanes[CHANNELS[self.turn]]
                self.turn = (self.turn + 1) % len(CHANNELS)
                if lane:
                    return lane.popleft()

    def clear(self, channel):
        with self.cond:
            self.lanes[channel].clear()

    def close(self):
        with self.cond:
            self.closed = True
            for lane in self.lanes.values():
                lane.clear()
            self.cond.notify_all()

    def status(self):
        with self.cond:
            return {name: {"queued": len(lane), "dropped": self.dropped[name],
                           "capacity": QUEUE_CAPACITY[name]}
                    for name, lane in self.lanes.items()}


class StreamVad:
    def __init__(self, config, stream):
        self.stream = stream
        self.vad, self.note = create_segmenter(config)
        self.lock = threading.Lock()
        self.origin_ms = None
        self.offset = 0
        self.history = np.empty(0, dtype=np.float32)
        self.preroll = max(0, int(config.get("vadPrerollMs") or 0)) * 16
        self.history_limit = self.preroll + 16 * (max(12000, int(config.get("vadMaxSpeechMs") or 0)) + 3000)

    def feed(self, pcm, end_ms, channel):
        with self.lock:
            if self.origin_ms is None:
                self.origin_ms = end_ms - len(pcm) * 1000 / SAMPLE_RATE
            earliest = self.offset - len(self.history)
            self.offset += len(pcm)
            if self.preroll:
                self.history = np.concatenate([self.history, pcm])
            items = []
            for offset, samples in self.vad.feed_positioned(pcm):
                if samples.size < SAMPLE_RATE // 10:
                    continue
                end = offset + len(samples)
                if self.preroll and offset > earliest:
                    prefix_at = max(earliest, offset - self.preroll)
                    samples = np.concatenate([self.history[prefix_at - earliest:offset - earliest], samples])
                    offset = prefix_at
                items.append(Utterance(channel, self.stream,
                                        round(self.origin_ms + offset * 1000 / SAMPLE_RATE),
                                        round(self.origin_ms + end * 1000 / SAMPLE_RATE), samples))
            if len(self.history) > self.history_limit:
                self.history = self.history[-self.history_limit:].copy()
            return items


class AsrRuntime:
    def __init__(self):
        self.lock = threading.Lock()
        self.streams = {}
        self.bindings = {}
        self.session = None
        self.next_id = 1
        self.segments_next_id = 1

    def start(self, config):
        selected = config.get("channels", list(CHANNELS))
        try:
            if not isinstance(selected, list):
                raise ValueError("channels must be an array of channel names")
            allowed = frozenset(channel_name(value) for value in selected)
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}
        engine = str(config.get("engine") or "").lower()
        if engine in ("", "off", "none"):
            self.stop()
            return {"ok": True, "engine": "off"}
        session = AsrSession(config, engine, allowed)
        with self.lock:
            self._stop_locked()
            self.session = session
            threading.Thread(target=self._worker_loop, args=(session,), daemon=True).start()
        return {"ok": True, "engine": engine, "loading": True, "vad": session.vad}

    def _stop_locked(self):
        if self.session is not None:
            self.session.work.close()
            self.session = None

    def stop(self):
        with self.lock:
            self._stop_locked()
        return {"ok": True}

    def attach(self, channel, stream, *, binding=None):
        """Register a fresh capture token before a device starts feeding blocks."""
        name = channel_name(channel)
        with self.lock:
            self._reset_channel(name)
            self.streams[name] = stream
            self.bindings[name] = dict(binding or {})

    def detach(self, channel, stream):
        with self.lock:
            if self.streams.get(channel) is stream:
                self.streams.pop(channel)
                self.bindings.pop(channel, None)
                self._reset_channel(channel)

    def _reset_channel(self, name):
        if self.session is not None:
            self.session.gates.pop(name, None)
            self.session.work.clear(name)
            self.session.events[name].clear()
            self.session.segments[name].clear()
            self.session.recent_db[name].clear()

    def feed(self, pcm, channel=DEFAULT_CHANNEL, *, stream=None, capture_end_ms=None):
        name = channel_name(channel)
        valid = lambda: self.streams.get(name) is stream
        with self.lock:
            session = self.session
            if session is None or not session.running or name not in session.allowed or not valid():
                return
            gate = session.gates.get(name)
        if gate is None:
            # Opening an ONNX model can take time; never hold the shared lock
            # over that operation or gate inference for any one channel.
            candidate = StreamVad(session.config, stream)
            with self.lock:
                if self.session is not session or not valid():
                    return
                gate = session.gates.setdefault(name, candidate)
        end_ms = time.time() * 1000 if capture_end_ms is None else capture_end_ms
        items = gate.feed(pcm, end_ms, name)
        with self.lock:
            if self.session is session and valid() and session.gates.get(name) is gate:
                for item in items:
                    session.work.put(item)

    def _current(self, session, item=None):
        return self.session is session and (item is None or self.streams.get(item.channel) is item.stream)

    def _worker_loop(self, session):
        try:
            backend = None if session.deferred else create_backend(session.config)
        except Exception as exc:
            with self.lock:
                if self._current(session):
                    session.error = str(exc)
                    session.running = session.loading = False
                    session.work.close()
            return
        with self.lock:
            if not self._current(session):
                return
        try:
            tagger = self._build_tagger(session.config)
        except Exception as exc:
            tagger = None
            with self.lock:
                if self._current(session):
                    session.error = f"tags: {exc}"
        with self.lock:
            if not self._current(session):
                return
            session.tagger = tagger
            session.loading = False
            if tagger is not None and tagger.error:
                session.error = f"tags: {tagger.error}"
        while True:
            try:
                item = session.work.get()
            except queue.Empty:
                return
            with self.lock:
                if not self._current(session, item):
                    continue
            try:
                self._process(session, item, backend, tagger)
            except Exception as exc:
                with self.lock:
                    if self._current(session, item):
                        session.error = str(exc)

    @staticmethod
    def _build_tagger(config):
        if not config.get("tags"):
            return None
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        path = str(config.get("tagModel") or "").strip() or os.path.join(
            root, "asr", "models", "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17"
        )
        return SenseVoiceTagger(path, num_threads=int(config.get("tagThreads") or 2))

    def _process(self, session, item, backend, tagger):
        name, _, start, end, pcm = item
        dur_sec = round(pcm.size / SAMPLE_RATE, 2)
        event = {"t": start, "captureStartMs": start, "captureEndMs": end,
                 "durSec": dur_sec, "channel": name}
        if session.deferred:
            event["wav"] = base64.b64encode(pcm_to_wav_bytes(pcm)).decode("ascii")
        else:
            result = backend.transcribe(pcm)
            text = (result.get("text") or "").strip()
            if not text:
                return
            if session.config.get("filterArtifacts", True) and is_artifact(text, dur_sec):
                with self.lock:
                    if self._current(session, item):
                        session.artifacts += 1
                        session.last_artifact = text[:80]
                return
            event.update(text=text, language=result.get("language") or "", ms=int(result.get("ms") or 0))
            if "confidence" in result:
                event["confidence"] = float(result.get("confidence") or 0.0)
        features = prosody(pcm)
        event["db"] = features["db"]
        if tagger is not None and tagger.available() and dur_sec >= 1.0:
            tags = tagger.tag(pcm)
            if tags:
                event.update(emotion=tags.get("emotion", "unknown"), emotionEvent=tags.get("event", "unknown"),
                             tagLanguage=tags.get("language", ""))
        with self.lock:
            if not self._current(session, item):
                return
            event.update(self.bindings.get(name, {}))
            levels = session.recent_db[name]
            baseline = statistics.median(levels) if len(levels) >= 3 else None
            event["style"] = voice_style(features, dur_sec, baseline)
            levels.append(features["db"])
            if session.deferred:
                event["id"] = self.segments_next_id
                self.segments_next_id += 1
                lane = session.segments[name]
            else:
                event["id"] = self.next_id
                self.next_id += 1
                session.last_ms = event["ms"]
                lane = session.events[name]
            if len(lane) == lane.maxlen:
                session.output_evicted[name] += 1
            lane.append(event)
            session.transcribed += 1

    def status(self):
        with self.lock:
            return (self.session or AsrSession({}, "off", frozenset())).status()

    def poll(self, since, deferred):
        """Return rows and status from the same ASR generation."""
        with self.lock:
            session = self.session
            status = (session or AsrSession({}, "off", frozenset())).status()
            lanes = {} if session is None else (session.segments if deferred else session.events)
            rows = sorted((event for lane in lanes.values() for event in lane if event["id"] > since),
                          key=lambda event: event["id"])
        if not deferred:
            return rows, status
        picked = []
        budget = SEGMENT_PAYLOAD_BUDGET
        for segment in rows[:SEGMENTS_PER_POLL]:
            size = len(segment["wav"])
            if picked and size > budget:
                break
            picked.append(segment)
            budget -= size
        return picked, status

    def events_since(self, since):
        return self.poll(since, deferred=False)[0]

    def segments_since(self, since):
        return self.poll(since, deferred=True)[0]


class AsrSession:
    def __init__(self, config, engine, allowed):
        self.config = dict(config)
        self.engine = engine
        self.allowed = allowed
        self.deferred = engine in ("dsh-speech", "deepseek-asr", "qwen-cloud")
        self.running = self.loading = engine != "off"
        self.vad = str(config.get("vadEngine") or "auto") if self.running else ""
        self.gates = {}
        self.work = ChannelQueue()
        self.tagger = None
        self.error = ""
        self.transcribed = self.artifacts = self.last_ms = 0
        self.last_artifact = ""
        self.recent_db = {name: deque(maxlen=12) for name in CHANNELS}
        self.events = {name: deque(maxlen=MAX_EVENTS * cap // 32) for name, cap in QUEUE_CAPACITY.items()}
        self.segments = {name: deque(maxlen=MAX_SEGMENTS * cap // 32) for name, cap in QUEUE_CAPACITY.items()}
        self.output_evicted = dict.fromkeys(CHANNELS, 0)

    def status(self):
        lanes = self.work.status()
        for name, row in lanes.items():
            gate = self.gates.get(name)
            row.update(enabled=name in self.allowed, outputEvicted=self.output_evicted[name],
                       vad=getattr(gate.vad, "name", "energy") if gate else "",
                       vadNote=gate.note if gate else "")
        primary = next((lanes[name] for name in CHANNELS if name in self.gates), {})
        return {
            "running": self.running, "loading": self.loading, "engine": self.engine,
            "deferred": self.deferred, "device": "host" if self.deferred else self.config.get("device", ""),
            "model": "sensevoice-local" if self.engine == "dsh-speech" else self.config.get("model", ""),
            "vad": primary.get("vad", self.vad), "vadNote": primary.get("vadNote", ""), "error": self.error,
            "transcribed": self.transcribed, "segments": sum(map(len, self.segments.values())),
            "artifacts": self.artifacts, "lastArtifact": self.last_artifact, "lastMs": self.last_ms,
            "events": sum(map(len, self.events.values())), "channels": lanes,
            "tags": self.tagger.status() if self.tagger is not None else {"engine": "off", "ready": False},
        }
