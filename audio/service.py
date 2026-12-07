"""
Audio channel sidecar for the 肥鱼实况 plugin (step 1: acoustic features).

Captures either the system output (WASAPI loopback, i.e. the game's sound) or a
microphone, computes cheap acoustic features locally, and exposes a compact
event stream over HTTP. No ML model is involved at this step: the model reasons
about atmosphere from numbers like loudness, bass share, tempo and silence.

Optionally it also names discrete sound events (knock, footsteps, alarm, glass
break …) with an AudioSet tagger, one inference per second over a rolling window.
That is a model, so it is opt-in: `/start {"soundTags": true}` and the weights are
present, otherwise the channel is pure arithmetic as before.

  GET  /health                       -> {"ok", "running", "device", ...}
  GET  /devices                      -> {"loopback": [...], "input": [...], "defaults": {...}}
  POST /start {"device": "loopback"|"default"|<index>, "soundTags": bool, "soundModel": "..."}
  POST /stop                         -> {"ok": true}
  GET  /events?since=<id>            -> {"events": [...], "running", "nextId"}
  GET  /asr/events?since=<id>        -> transcribed lines for the Python engines
  GET  /asr/segments?since=<id>      -> deferred WAV segments for the Host's dsh-speech engine
  POST /asr/start {"engine": ..., ...}
  POST /asr/stop
  POST /shutdown                     -> {"ok": true}

Every feature event is a compact dict:
  {"id": 7, "t": 1733..., "db": -22.4, "bass": 0.61, "centroid": 1840,
   "bpm": 126, "state": "loud", "tags": ["低频压迫", "快节奏"], "silenceSec": 0}

and a sound event is the same shape with `"state": "sound"` and
  "labels": [{"name": "Knock", "prob": 0.91}], "tags": ["Knock"].
"""

import argparse
import json
import math
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault("PYTHONUTF8", "1")

import numpy as np  # noqa: E402  (kept after env setup for UTF-8)

from asr_runtime import AsrRuntime  # noqa: E402  (same directory)
from tags import CedTagger  # noqa: E402  (same directory)

SAMPLE_RATE = 16000
CHUNK_MS = 50
WINDOW_MS = 500
BPM_WINDOW_SEC = 4.0

STATE_LOCK = threading.Lock()
STATE = {
    "running": False,
    "device": None,
    "error": "",
    "events": [],
    "next_id": 1,
    "thread": None,
    "stop": None,
    "sample_rate": 0,
    "channels": 0,
    "frames": 0,
    "latest": None,
}

MAX_EVENTS = 500

# Channel registry (A0). The legacy single-stream STATE above stays as-is so the
# old /start path keeps working byte for byte; each extra channel gets its own
# state dict, lock and capture thread, and the plugin reads them through
# /channels. Event ids stay globally monotonic: index.js keeps one "since"
# cursor, so two channels numbering from 1 would silently drop lines.
CHANNELS = {}
CHANNEL_LOCK = threading.Lock()
EVENT_ID = {"value": 1}
EVENT_ID_LOCK = threading.Lock()
CHANNEL_NAMES = ("game", "desktop", "player")


def next_event_id():
    """One id space for every channel; the Host merges by id, not by arrival."""
    with EVENT_ID_LOCK:
        value = EVENT_ID["value"]
        EVENT_ID["value"] = value + 1
        return value


def blank_state():
    """A fresh per-channel state with the same shape as the legacy STATE."""
    return {
        "running": False,
        "device": None,
        "error": "",
        "events": [],
        "next_id": 1,
        "thread": None,
        "stop": None,
        "sample_rate": 0,
        "channels": 0,
        "frames": 0,
        "latest": None,
    }

# Speech-to-text channel; independent from the acoustic feature channel.
ASR = AsrRuntime()

# Optional AudioSet tagger for discrete sound events. Loaded on /start when the
# plugin asks for it, because it is the only part of this sidecar that needs
# weights.
SOUND = {"tagger": None, "error": "", "last": "", "lastAt": 0.0}


def configure_sound(enabled, model_dir):
    """Load or drop the sound tagger. Failure is reported, never raised."""
    if not enabled:
        SOUND.update({"tagger": None, "error": "", "last": "", "lastAt": 0.0})
        return {"enabled": False}
    if SOUND["tagger"] is not None:
        return {"enabled": True, "model": SOUND["tagger"].model_dir}
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    directory = str(model_dir or "").strip() or os.path.join(
        root, "asr", "models", "sherpa-onnx-ced-mini-audio-tagging-2024-04-19"
    )
    tagger = CedTagger(directory)
    SOUND.update({"tagger": tagger, "error": tagger.error, "last": "", "lastAt": 0.0})
    return {"enabled": tagger.available(), "error": tagger.error, "model": directory}


def list_devices():
    """Enumerate loopback (system output) and microphone devices."""
    import pyaudiowpatch as pyaudio

    audio = pyaudio.PyAudio()
    try:
        loopback = []
        try:
            for info in audio.get_loopback_device_info_generator():
                loopback.append({
                    "index": int(info["index"]),
                    "name": str(info["name"]),
                    "rate": int(info["defaultSampleRate"]),
                    "channels": int(info["maxInputChannels"]),
                })
        except Exception:  # noqa: BLE001 - older Windows builds lack the helper
            loopback = []
        inputs = []
        for info in audio.get_device_info_generator():
            if info.get("isLoopbackDevice"):
                continue
            if int(info.get("maxInputChannels", 0)) <= 0:
                continue
            inputs.append({
                "index": int(info["index"]),
                "name": str(info["name"]),
                "rate": int(info["defaultSampleRate"]),
                "channels": int(info["maxInputChannels"]),
            })
        defaults = {"loopback": None, "input": None}
        try:
            defaults["loopback"] = int(audio.get_default_wasapi_loopback()["index"])
        except Exception:  # noqa: BLE001
            pass
        try:
            defaults["input"] = int(audio.get_default_input_device_info()["index"])
        except Exception:  # noqa: BLE001
            pass
        return {"loopback": loopback, "input": inputs, "defaults": defaults}
    finally:
        if audio is not None:
            audio.terminate()


def resample_to_16k(samples, rate):
    """Linear resample to 16 kHz; features do not need anything fancier."""
    if rate == SAMPLE_RATE or samples.size == 0:
        return samples.astype(np.float32)
    duration = samples.size / float(rate)
    target = max(1, int(duration * SAMPLE_RATE))
    source_positions = np.linspace(0.0, duration, num=samples.size, endpoint=False)
    target_positions = np.linspace(0.0, duration, num=target, endpoint=False)
    return np.interp(target_positions, source_positions, samples).astype(np.float32)


def estimate_bpm(onset_energies, hop_sec):
    """Autocorrelation of the onset envelope, 60-180 BPM."""
    if len(onset_energies) < 12:
        return 0
    envelope = np.asarray(onset_energies, dtype=np.float32)
    envelope = envelope - envelope.mean()
    if float(np.abs(envelope).sum()) < 1e-6:
        return 0
    correlation = np.correlate(envelope, envelope, mode="full")[len(envelope) - 1:]
    if correlation[0] <= 0:
        return 0
    correlation = correlation / correlation[0]
    best_lag = 0
    best_score = 0.0
    min_lag = max(1, int(60.0 / 180.0 / hop_sec))
    max_lag = max(min_lag + 1, int(60.0 / 60.0 / hop_sec))
    for lag in range(min_lag, min(max_lag + 1, len(correlation))):
        if correlation[lag] > best_score:
            best_score = float(correlation[lag])
            best_lag = lag
    if best_lag <= 0 or best_score < 0.25:
        return 0
    return int(round(60.0 / (best_lag * hop_sec)))


def classify(db, bass, bpm, flux, silence_sec, flatness=0.5, speech=0.0, high=0.0):
    """Turn numbers into coarse atmosphere tags and sound events. No ML model."""
    if db < -50:
        state = "silent"
    elif db < -35:
        state = "quiet"
    elif db < -20:
        state = "normal"
    else:
        state = "loud"
    sounds = []
    if state != "silent":
        if flatness < 0.18 and bpm:
            sounds.append("音乐/节拍")
        if 0.2 <= flatness <= 0.65 and speech >= 0.45:
            sounds.append("人声/语音")
        if flatness > 0.6:
            sounds.append("环境噪声")
        if flux > 0.45:
            sounds.append("突发音效")
        if bass >= 0.5 and high < 0.15:
            sounds.append("低频轰鸣")
    tags = list(sounds)
    if state == "silent":
        tags.append("安静")
        if silence_sec >= 3:
            tags.append("悬念")
    else:
        if bass >= 0.55 and db > -32:
            tags.append("低频压迫")
        if bpm >= 110 and db > -28:
            tags.append("快节奏")
        if bpm and bpm < 70 and db < -25:
            tags.append("舒缓")
        if flux > 0.35 and db > -28:
            tags.append("有动静")
        if state == "loud":
            tags.append("响度偏高")
        if not tags:
            tags.append("平稳")
    return state, tags, sounds


class SyntheticStream(object):
    """A 440 Hz tone at 16 kHz.

    The channel machinery (threads, event ids, /events merge, level features)
    can then be exercised on a machine with no capture device at all — which is
    exactly the machine the smoke test runs on.
    """

    def __init__(self):
        self.phase = 0.0

    def read(self, frames, exception_on_overflow=False):
        t = (np.arange(frames, dtype=np.float32) + self.phase) / 16000.0
        data = (0.2 * np.sin(2 * np.pi * 440.0 * t) * 32767).astype(np.int16)
        self.phase += frames
        return data.tobytes()

    def stop_stream(self):
        pass

    def close(self):
        pass


def capture_loop(stop_event, device_selector, state=None, state_lock=None, channel="game"):
    """Capture one device into `state`.

    Defaults keep the legacy single-stream call working; the channel API passes
    its own state and lock so three streams never share a counter or a buffer.
    """
    if state is None:
        state = STATE
    if state_lock is None:
        state_lock = STATE_LOCK
    # Only the game channel feeds the shared ASR: one segmenter cannot keep two
    # devices apart, and a mixed stream would invent dialogue nobody spoke.
    # Desktop and player still produce level and tag events.
    # Game and player lines are worth transcribing; a desktop notification is
    # not (it is usually a music player or a system chime, and every extra line
    # costs a full CPU transcription pass). The player channel is off by
    # default, so this only adds work when the player enabled the microphone.
    asr_channel = channel if channel in ("game", "player") else None
    """Capture audio and append feature events until stop_event is set."""
    audio = None
    stream = None
    try:
        if str(device_selector) == "synthetic":
            rate = SAMPLE_RATE
            channels = 1
            frames_per_chunk = max(1, int(rate * CHUNK_MS / 1000))
            stream = SyntheticStream()
            info = {"index": -1, "name": "synthetic", "defaultSampleRate": rate, "maxInputChannels": 1}
        else:
            import pyaudiowpatch as pyaudio
            audio = pyaudio.PyAudio()
            if device_selector == "loopback":
                info = audio.get_default_wasapi_loopback()
            elif device_selector == "default":
                info = audio.get_default_input_device_info()
            else:
                info = audio.get_device_info_by_index(int(device_selector))
            rate = int(info["defaultSampleRate"])
            channels = max(1, int(info["maxInputChannels"]))
            frames_per_chunk = max(1, int(rate * CHUNK_MS / 1000))
            stream = audio.open(
                format=pyaudio.paInt16,
                channels=channels,
                rate=rate,
                frames_per_buffer=frames_per_chunk,
                input=True,
                input_device_index=int(info["index"]),
            )
        with state_lock:
            state["device"] = {"index": int(info["index"]), "name": str(info["name"]), "rate": rate, "channels": channels}
            state["sample_rate"] = rate
            state["channels"] = channels

        window_chunks = max(1, int(WINDOW_MS / CHUNK_MS))
        buffer = []
        onsets = []
        last_flux = 0.0
        silence_started = time.time()
        last_event = 0.0
        previous_sound_state = None
        previous_tags = None
        # Rolling audio for the sound tagger: 3 x 500 ms blocks = 1.5 s, enough
        # context for a knock or a footstep without a long reaction lag.
        sound_buffer = []
        sound_tick = 0

        while not stop_event.is_set():
            raw = stream.read(frames_per_chunk, exception_on_overflow=False)
            samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
            if channels > 1:
                samples = samples.reshape(-1, channels).mean(axis=1)
            buffer.append(samples)
            with state_lock:
                state["frames"] += 1
            if len(buffer) < window_chunks:
                continue

            block = np.concatenate(buffer)
            buffer = []
            block = resample_to_16k(block, rate)
            if asr_channel is not None:
                ASR.feed(block, asr_channel)
            rms = float(np.sqrt(np.mean(block ** 2)) + 1e-9)
            db = 20.0 * math.log10(rms)
            spectrum = np.abs(np.fft.rfft(block * np.hanning(len(block))))
            freqs = np.fft.rfftfreq(len(block), 1.0 / SAMPLE_RATE)
            total = float(spectrum.sum()) + 1e-9
            centroid = float((freqs * spectrum).sum() / total)
            bass = float(spectrum[(freqs >= 20) & (freqs <= 250)].sum() / total)
            speech = float(spectrum[(freqs >= 300) & (freqs <= 3000)].sum() / total)
            high = float(spectrum[freqs >= 4000].sum() / total)
            flux = float(np.abs(np.diff(spectrum)).sum() / total)
            # Spectral flatness: near 0 = tonal/music, near 1 = broadband noise.
            power = np.maximum(spectrum, 1e-12)
            flatness = float(np.exp(np.mean(np.log(power))) / np.mean(power))
            onsets.append(max(0.0, flux - last_flux))
            last_flux = flux
            max_onsets = int(BPM_WINDOW_SEC / (WINDOW_MS / 1000.0))
            if len(onsets) > max_onsets:
                onsets = onsets[-max_onsets:]
            bpm = estimate_bpm(onsets, WINDOW_MS / 1000.0)

            if db < -50:
                silence_sec = time.time() - silence_started
            else:
                silence_started = time.time()
                silence_sec = 0.0

            sound_state, tags, sounds = classify(db, bass, bpm, flux, silence_sec, flatness, speech, high)
            with state_lock:
                state["latest"] = {
                    "t": int(time.time() * 1000),
                    "db": round(db, 1),
                    "bass": round(bass, 3),
                    "bpm": int(bpm),
                    "state": sound_state,
                    "tags": tags,
                    "sounds": sounds,
                }

            # ---- discrete sound events (opt-in model) -------------------
            # One inference per second on the last ~1.5 s. The cost measured on
            # this machine is ~0.02 s per window, so it runs inline; the gate
            # below keeps it from dominating the feature loop.
            tagger = SOUND["tagger"]
            if tagger is not None and tagger.available():
                sound_buffer.append(block)
                while len(sound_buffer) > 4:
                    sound_buffer.pop(0)
                sound_tick += 1
                if sound_tick % 3 == 0 and len(sound_buffer) >= 3:
                    now_sound = time.time()
                    try:
                        labels = tagger.tag(np.concatenate(sound_buffer[-3:]))
                    except Exception as exc:  # noqa: BLE001 - one bad window must not stop capture
                        SOUND["error"] = str(exc)
                        labels = []
                    top = labels[0]["name"] if labels else ""
                    # A knock that repeats is one event, not one per second.
                    if top and (top != SOUND["last"] or (now_sound - SOUND["lastAt"]) >= 8.0):
                        SOUND["last"] = top
                        SOUND["lastAt"] = now_sound
                        sound_event = {
                            "id": 0,
                            "t": int(now_sound * 1000),
                            "kind": "sound",
                            "channel": channel,
                            "db": round(db, 1),
                            "state": "sound",
                            "tags": [item["name"] for item in labels],
                            "labels": labels,
                            "silenceSec": 0.0,
                        }
                        with state_lock:
                            sound_event["id"] = next_event_id()
                            state["events"].append(sound_event)
                            if len(state["events"]) > MAX_EVENTS:
                                state["events"] = state["events"][-MAX_EVENTS:]

            now = time.time()
            changed = sound_state != previous_sound_state or tags != previous_tags
            if changed or (now - last_event) >= 5.0:
                previous_sound_state = sound_state
                previous_tags = tags
                last_event = now
                event = {
                    "id": 0,
                    "t": int(now * 1000),
                    "db": round(db, 1),
                    "bass": round(bass, 3),
                    "centroid": int(centroid),
                    "bpm": int(bpm),
                    "state": sound_state,
                    "tags": tags,
                    "sounds": sounds,
                    "flatness": round(flatness, 3),
                    "speech": round(speech, 3),
                    "silenceSec": round(silence_sec, 1),
                    "channel": channel,
                }
                with state_lock:
                    event["id"] = next_event_id()
                    state["events"].append(event)
                    if len(state["events"]) > MAX_EVENTS:
                        state["events"] = state["events"][-MAX_EVENTS:]
    except Exception as exc:  # noqa: BLE001 - surface the reason instead of dying
        with state_lock:
            state["error"] = str(exc)
    finally:
        try:
            if stream is not None:
                stream.stop_stream()
                stream.close()
        except Exception:  # noqa: BLE001
            pass
        if audio is not None:
            audio.terminate()
        with state_lock:
            state["running"] = False


def start_capture(device_selector):
    with STATE_LOCK:
        if STATE["running"]:
            return {"ok": True, "already": True, "device": STATE["device"]}
        stop_event = threading.Event()
        STATE["stop"] = stop_event
        STATE["error"] = ""
        STATE["running"] = True
        STATE["events"] = []
        STATE["next_id"] = 1
        STATE["frames"] = 0
        thread = threading.Thread(target=capture_loop, args=(stop_event, device_selector), daemon=True)
        STATE["thread"] = thread
        thread.start()
    # Give the thread a moment to fail loudly (bad device, busy device).
    time.sleep(0.4)
    with STATE_LOCK:
        if STATE["error"]:
            STATE["running"] = False
            return {"ok": False, "error": STATE["error"]}
        return {"ok": True, "device": STATE["device"]}


def stop_capture():
    with STATE_LOCK:
        stop_event = STATE["stop"]
        STATE["running"] = False
    if stop_event is not None:
        stop_event.set()
    SOUND.update({"last": "", "lastAt": 0.0})
    return {"ok": True}



def _channel_entry(name):
    with CHANNEL_LOCK:
        entry = CHANNELS.get(name)
        if entry is None:
            entry = {
                "state": blank_state(),
                "lock": threading.Lock(),
                "stop": None,
                "source": "",
                "started_at": 0.0,
            }
            CHANNELS[name] = entry
        return entry


def start_channel(name, source):
    """Start one named channel. A second start is reported, not applied twice."""
    if name not in CHANNEL_NAMES:
        return {"ok": False, "error": "unknown channel: " + str(name), "channel": str(name)}
    selector = str(source or "").strip() or "loopback"
    entry = _channel_entry(name)
    with entry["lock"]:
        if entry["state"]["running"]:
            return {"ok": True, "already": True, "channel": name, "source": entry["source"]}
        state = blank_state()
        stop_event = threading.Event()
        state["stop"] = stop_event
        state["running"] = True
        entry["state"] = state
        entry["stop"] = stop_event
        entry["source"] = selector
        entry["started_at"] = time.time()
        thread = threading.Thread(
            target=capture_loop,
            args=(stop_event, selector, state, entry["lock"], name),
            daemon=True,
        )
        state["thread"] = thread
        thread.start()
    # Give the capture thread a moment to fail loudly (bad device, busy device).
    time.sleep(0.6)
    with entry["lock"]:
        error = entry["state"]["error"]
        alive = thread.is_alive()
    if error or not alive:
        with entry["lock"]:
            entry["state"]["running"] = False
        return {"ok": False, "channel": name, "source": selector, "error": error or "device unavailable"}
    return {"ok": True, "channel": name, "source": selector}


def stop_channel(name):
    entry = _channel_entry(name)
    with entry["lock"]:
        stop_event = entry["stop"]
        entry["state"]["running"] = False
    if stop_event is not None:
        stop_event.set()
    return {"ok": True, "channel": name}


def channel_status():
    """One entry per channel, in a stable order, for /channels and /health."""
    out = []
    with CHANNEL_LOCK:
        names = list(CHANNELS.keys())
    for name in names:
        entry = CHANNELS.get(name)
        if entry is None:
            continue
        with entry["lock"]:
            state = entry["state"]
            out.append({
                "channel": name,
                "running": bool(state["running"]),
                "source": entry["source"],
                "startedAt": entry["started_at"],
                "lastError": state["error"],
                "events": len(state["events"]),
                "frames": state["frames"],
            })
    # The legacy /start path is the game channel: report it as such.
    with STATE_LOCK:
        legacy_running = bool(STATE["running"])
        legacy_device = STATE["device"]
        legacy_error = STATE["error"]
        legacy_events = len(STATE["events"])
        legacy_frames = STATE["frames"]
    if legacy_running and not any(item["channel"] == "game" for item in out):
        out.insert(0, {
            "channel": "game",
            "running": True,
            "source": legacy_device or "",
            "startedAt": 0.0,
            "lastError": legacy_error,
            "events": legacy_events,
            "frames": legacy_frames,
        })
    return out


def all_events_since(since):
    """Every channel's events, merged by id: one cursor serves all streams."""
    events = []
    with STATE_LOCK:
        events.extend(event for event in STATE["events"] if event["id"] > since)
    with CHANNEL_LOCK:
        entries = [CHANNELS[name] for name in list(CHANNELS.keys())]
    for entry in entries:
        with entry["lock"]:
            events.extend(event for event in entry["state"]["events"] if event["id"] > since)
    events.sort(key=lambda event: event["id"])
    return events


class Handler(BaseHTTPRequestHandler):
    server_version = "dsh-game-companion-audio/1.0"

    def log_message(self, fmt, *args):  # noqa: A003 - keep the log quiet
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
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:  # noqa: BLE001
            return {}

    def do_GET(self):  # noqa: N802
        path, _, query = self.path.partition("?")
        if path == "/health":
            with STATE_LOCK:
                payload = {
                    "ok": True,
                    "running": STATE["running"],
                    "device": STATE["device"],
                    "error": STATE["error"],
                    "events": len(STATE["events"]),
                    "frames": STATE["frames"],
                    "asr": ASR.status(),
                }
            # channel_status() takes the same lock: never call it inside the block.
            payload["channels"] = channel_status()
            tagger = SOUND["tagger"]
            payload["sound"] = tagger.status() if tagger is not None else {"engine": "off", "ready": False}
            payload["sound"]["error"] = payload["sound"].get("error") or SOUND["error"]
            self._json(200, payload)
            return
        if path == "/channels":
            self._json(200, {"channels": channel_status()})
            return
        if path == "/devices":
            try:
                self._json(200, list_devices())
            except Exception as exc:  # noqa: BLE001
                self._json(500, {"error": str(exc)})
            return
        if path == "/events":
            since = 0
            for part in query.split("&"):
                if part.startswith("since="):
                    try:
                        since = int(part[6:])
                    except ValueError:
                        since = 0
            events = all_events_since(since)
            with STATE_LOCK:
                legacy_running = STATE["running"]
                legacy_device = STATE["device"]
                legacy_error = STATE["error"]
            channels = channel_status()
            self._json(200, {
                "events": events,
                "running": legacy_running or any(item["running"] for item in channels),
                "nextId": EVENT_ID["value"],
                "device": legacy_device,
                "error": legacy_error,
                "channels": channels,
            })
            return
        if path == "/level":
            with STATE_LOCK:
                latest = STATE["latest"]
                running = STATE["running"]
                device = STATE["device"]
            age = None if latest is None else max(0, int(time.time() * 1000) - latest["t"])
            self._json(200, {
                "running": running,
                "device": device,
                "level": latest,
                "ageMs": age,
            })
            return
        if path == "/asr/status":
            self._json(200, ASR.status())
            return
        if path == "/asr/events":
            since = 0
            for part in query.split("&"):
                if part.startswith("since="):
                    try:
                        since = int(part[6:])
                    except ValueError:
                        since = 0
            self._json(200, {"events": ASR.events_since(since), "status": ASR.status()})
            return
        if path == "/asr/segments":
            # dsh-speech path: the Host transcriber pulls WAVs, not text.
            since = 0
            for part in query.split("&"):
                if part.startswith("since="):
                    try:
                        since = int(part[6:])
                    except ValueError:
                        since = 0
            self._json(200, {"segments": ASR.segments_since(since), "status": ASR.status()})
            return
        self._json(404, {"error": "unknown path"})

    def do_POST(self):  # noqa: N802
        path = self.path.partition("?")[0]
        if path == "/start":
            body = self._body()
            selector = body.get("device", "loopback")
            # The sound tagger is configured before capture starts: loading a
            # model mid-stream would drop the first second of audio.
            sound = configure_sound(bool(body.get("soundTags")), body.get("soundModel"))
            # A machine with no capture device must get a JSON error, not a
            # dropped connection: the old path let the exception escape do_POST.
            try:
                result = start_capture(selector)
            except Exception as exc:  # noqa: BLE001 - report, never kill the handler
                result = {"ok": False, "error": str(exc)}
            result["sound"] = sound
            self._json(200, result)
            return
        if path == "/channels/start":
            body = self._body()
            wanted = body.get("channels")
            if not isinstance(wanted, list):
                wanted = [{"channel": body.get("channel", "game"), "source": body.get("source", "loopback")}]
            results = []
            for item in wanted:
                if not isinstance(item, dict):
                    continue
                if item.get("enabled") is False:
                    continue
                results.append(start_channel(item.get("channel", "game"), item.get("source", "loopback")))
            self._json(200, {"ok": all(result.get("ok") for result in results) if results else True, "results": results})
            return
        if path == "/channels/stop":
            body = self._body()
            wanted = body.get("channels")
            if not isinstance(wanted, list) or not wanted:
                with CHANNEL_LOCK:
                    wanted = list(CHANNELS.keys())
            results = [stop_channel(name) for name in wanted]
            self._json(200, {"ok": True, "results": results})
            return
        if path == "/stop":
            self._json(200, stop_capture())
            return
        if path == "/asr/start":
            self._json(200, ASR.start(self._body()))
            return
        if path == "/asr/stop":
            self._json(200, ASR.stop())
            return
        if path == "/shutdown":
            stop_capture()
            ASR.stop()
            self._json(200, {"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        self._json(404, {"error": "unknown path"})


def main():
    parser = argparse.ArgumentParser(description="Audio feature sidecar for 肥鱼实况")
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"[audio] listening on http://{args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_capture()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
