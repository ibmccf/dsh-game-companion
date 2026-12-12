"""
Audio channel sidecar for the 肥鱼实况 plugin (step 1: acoustic features).

Captures an identified game's process audio, system output (desktop loopback),
or a microphone; computes cheap acoustic features locally and exposes a compact
event stream over HTTP. No ML model is involved at this step: the model reasons
about atmosphere from numbers like loudness, bass share, tempo and silence.

Optionally it also names discrete sound events (knock, footsteps, alarm, glass
break …) with an AudioSet tagger, one inference per second over a rolling window.
That is a model, so it is opt-in: `/start {"soundTags": true}` and the weights are
present, otherwise the channel is pure arithmetic as before.

  GET  /health                       -> {"ok", "running", "device", ...}
  GET  /devices                      -> {"loopback": [...], "input": [...], "defaults": {...}}
  POST /start {"device": "loopback"|"default"|<index>, "soundTags": bool, "soundModel": "..."}
  POST /channels/start              -> {"ok", "results", ...} (game requires window HWND/PID)
  POST /channels/stop               -> {"ok", "results"}
  POST /stop                         -> {"ok": true}
  GET  /events?since=<id>            -> {"events": [...], "running", "nextId"}
  GET  /asr/events?since=<id>        -> transcribed lines for the Python engines
  GET  /asr/segments?since=<id>      -> deferred WAV segments for Host engines
                                        (dsh-speech, deepseek-asr, qwen-cloud)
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
import hmac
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
from window_pcm import WindowPcmStream, hwnd_value, valid_pid  # noqa: E402

SAMPLE_RATE = 16000
CHUNK_MS = 50
WINDOW_MS = 500
BPM_WINDOW_SEC = 4.0

# The lock protects short state updates only, including assigning IDs and
# taking a complete cross-channel snapshot for the Host's one polling cursor.
STATE_LOCK = threading.RLock()
MAX_EVENTS = 500
CHANNELS = {}
EVENT_ID = {"value": 1}
CHANNEL_NAMES = ("game", "desktop", "player")
DEFAULT_SOURCE = {"game": "window", "desktop": "loopback", "player": "default"}
STOP_REVISION = dict.fromkeys((*CHANNEL_NAMES, "legacy"), 0)
WINDOW_READY_SEC = 3.0


def append_event(state, event):
    with STATE_LOCK:
        if state["stop"].is_set():
            return
        event.update(state["binding"])
        event["id"] = EVENT_ID["value"]
        EVENT_ID["value"] += 1
        state["events"].append(event)
        if len(state["events"]) > MAX_EVENTS:
            state["events"].pop(0)


def blank_state():
    """A fresh per-channel state with the same shape as the legacy STATE."""
    return {
        "running": False,
        "phase": "stopped",
        "binding": {},
        "window_stream": None,
        "device": None,
        "error": "",
        "events": [],
        "thread": None,
        "stop": threading.Event(),
        "ready": threading.Event(),
        "source": "",
        "started_at": 0.0,
        "expected_name": "",
        "sample_rate": 0,
        "channels": 0,
        "frames": 0,
        "latest": None,
    }

STATE = blank_state()  # legacy /start, a mutually exclusive game capture
ASR = AsrRuntime()

# Optional AudioSet tagger for discrete sound events. Loaded on /start when the
# plugin asks for it, because it is the only part of this sidecar that needs
# weights.
def configure_sound(enabled, model_dir):
    """Load a generation-local CED model; never reuse its mutable state."""
    if not enabled:
        return {"enabled": False, "channel": "game"}, None
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    directory = str(model_dir or "").strip() or os.path.join(
        root, "asr", "models", "sherpa-onnx-ced-mini-audio-tagging-2024-04-19"
    )
    tagger = CedTagger(directory)
    return {"enabled": tagger.available(), "error": tagger.error, "model": directory, "channel": "game"}, tagger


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
        # The same endpoint may appear under MME, DirectSound and WASAPI.
        # Use one backend so a unique WASAPI endpoint is not rejected as a duplicate.
        wasapi = audio.get_host_api_info_by_type(pyaudio.paWASAPI)["index"]
        for info in audio.get_device_info_generator():
            if info.get("hostApi") != wasapi or info.get("isLoopbackDevice"):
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
        time.sleep(frames / SAMPLE_RATE)
        t = (np.arange(frames, dtype=np.float32) + self.phase) / SAMPLE_RATE
        # Alternate tone and silence so the deterministic energy VAD also
        # produces utterances without a microphone or downloaded model.
        data = (0.2 * np.sin(2 * np.pi * 440.0 * t) * (t % 2 < 1) * 32767).astype(np.int16)
        self.phase += frames
        return data.tobytes()

    def stop_stream(self):
        pass

    def close(self):
        pass


def fail_window(state, error):
    with STATE_LOCK:
        if not state["stop"].is_set():
            state["error"] = error
            _stop_state("game", state)


def capture_loop(channel, state, tagger):
    """Capture one device in a generation-private state."""
    stop_event = state["stop"]
    device_selector = state["source"]
    audio = None
    window_stream = state["window_stream"]
    stream = window_stream
    dtype = "<i2" if window_stream is not None else np.int16
    try:
        if stop_event.is_set():
            return
        if stream is not None:
            rate = SAMPLE_RATE
            channels = 1
            frames_per_chunk = max(1, int(rate * CHUNK_MS / 1000))
            target = stream.open()
            info = {"index": -1, "name": str(target.get("processName") or "window")}
        elif device_selector == "synthetic":
            rate = SAMPLE_RATE
            channels = 1
            frames_per_chunk = max(1, int(rate * CHUNK_MS / 1000))
            stream = SyntheticStream()
            info = {"index": -1, "name": "synthetic", "defaultSampleRate": rate, "maxInputChannels": 1}
            check_device_name(state, info)
        else:
            import pyaudiowpatch as pyaudio
            audio = pyaudio.PyAudio()
            if device_selector == "loopback":
                info = audio.get_default_wasapi_loopback()
            elif device_selector == "default":
                info = audio.get_default_input_device_info()
            else:
                info = audio.get_device_info_by_index(int(device_selector))
            check_device_name(state, info)
            rate = int(info["defaultSampleRate"])
            channels = int(info["maxInputChannels"])
            if channels <= 0:
                raise ValueError("device has no capture channels")
            frames_per_chunk = max(1, int(rate * CHUNK_MS / 1000))
            if stop_event.is_set():
                return
            stream = audio.open(
                format=pyaudio.paInt16,
                channels=channels,
                rate=rate,
                frames_per_buffer=frames_per_chunk,
                input=True,
                input_device_index=int(info["index"]),
            )
        with STATE_LOCK:
            if stop_event.is_set():
                return
            state["device"] = {"index": int(info["index"]), "name": str(info["name"]), "rate": rate,
                               "channels": channels, **state["binding"]}
            state["running"] = True
            state["phase"] = "running"
            state["ready"].set()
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
        last_sound = ""
        last_sound_at = 0.0
        block_end_ms = None

        while not stop_event.is_set():
            raw = stream.read(frames_per_chunk, exception_on_overflow=False)
            read_ms = window_stream.first_capture_end_ms if window_stream is not None else time.time() * 1000
            if stop_event.is_set():
                break
            samples = np.frombuffer(raw, dtype=dtype).astype(np.float32) / 32768.0
            if channels > 1:
                samples = samples.reshape(-1, channels).mean(axis=1)
            if not samples.size:
                continue
            # Anchor a sample clock at the first read, not at ASR queue or
            # inference time. Processing delays never stretch captured audio.
            duration_ms = samples.size * 1000 / rate
            block_end_ms = read_ms if block_end_ms is None else block_end_ms + duration_ms
            buffer.append(samples)
            with STATE_LOCK:
                if stop_event.is_set():
                    break
                state["frames"] += 1
            if len(buffer) < window_chunks:
                continue

            block = np.concatenate(buffer)
            buffer = []
            block = resample_to_16k(block, rate)
            ASR.feed(block, channel, stream=state["stop"], capture_end_ms=block_end_ms)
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
            with STATE_LOCK:
                if stop_event.is_set():
                    break
                state["latest"] = {
                    **state["binding"],
                    "channel": channel,
                    "t": int(block_end_ms),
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
            if tagger is not None and tagger.available():
                sound_buffer.append(block)
                while len(sound_buffer) > 4:
                    sound_buffer.pop(0)
                sound_tick += 1
                if sound_tick % 3 == 0 and len(sound_buffer) >= 3:
                    try:
                        labels = tagger.tag(np.concatenate(sound_buffer[-3:]))
                    except Exception as exc:  # noqa: BLE001 - one bad window must not stop capture
                        with STATE_LOCK:
                            if not stop_event.is_set():
                                state["sound_error"] = str(exc)
                        labels = []
                    top = labels[0]["name"] if labels else ""
                    # A knock that repeats is one event, not one per second.
                    if top and (top != last_sound or (block_end_ms - last_sound_at) >= 8000):
                        last_sound = top
                        last_sound_at = block_end_ms
                        sound_event = {
                            "t": int(block_end_ms),
                            "kind": "sound",
                            "channel": channel,
                            "db": round(db, 1),
                            "state": "sound",
                            "tags": [item["name"] for item in labels],
                            "labels": labels,
                            "silenceSec": 0.0,
                        }
                        append_event(state, sound_event)

            now = block_end_ms / 1000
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
                append_event(state, event)
    except Exception as exc:  # noqa: BLE001 - surface the reason instead of dying
        with STATE_LOCK:
            if not stop_event.is_set():
                state["error"] = str(exc)
    finally:
        with STATE_LOCK:
            _stop_state(channel, state, clear_events=window_stream is not None)
        try:
            if stream is not None:
                if window_stream is None:
                    stream.stop_stream()
                stream.close()
        except Exception:  # noqa: BLE001
            pass
        if audio is not None:
            audio.terminate()


def check_device_name(state, info):
    expected = state["expected_name"]
    actual = str(info["name"]).strip()
    if expected and expected != actual:
        raise ValueError(f"capture device changed: expected {expected!r}, found {actual!r}")


def _stop_state(channel, state, clear_events=True):
    state["stop"].set()
    state["running"] = False
    state["phase"] = "error" if state["error"] else "stopped"
    state["ready"].set()
    state["latest"] = None
    if clear_events:
        state["events"].clear()
    ASR.detach(channel, state["stop"])


def _active(state):
    return state is not None and state["thread"] is not None and not state["stop"].is_set()


def window_request_issue(source, enabled, hwnd, pid, binding_id):
    if source != "window" or enabled is not True:
        return "game capture requires source=window and enabled=true"
    if not hwnd_value(hwnd) or not valid_pid(pid):
        return "game window capture requires a positive hex HWND and integer PID"
    if binding_id is not None and not (isinstance(binding_id, str) and 0 < len(binding_id) <= 128):
        return "invalid game window bindingId"
    return ""


def start_channel(name, source=None, *, expected_name=None, legacy=False, tagger=None, revision=None,
                  hwnd=None, pid=None, enabled=None, binding_id=None, window_audio_helper=None,
                  window_audio_dotnet=None):
    """Open and check one device; never report a pending open as running."""
    global STATE
    if name not in CHANNEL_NAMES:
        return {"ok": False, "channel": str(name), "phase": "error", "error": "unknown channel: " + str(name)}
    selector = ("loopback" if legacy else DEFAULT_SOURCE[name]) if source is None else str(source).strip()
    expected = str(expected_name or "").strip()
    modern_game = name == "game" and not legacy
    window = modern_game and selector == "window"
    numeric = selector.isascii() and selector.isdecimal()
    binding = {}
    result = {"channel": name, "source": selector}
    if window:
        issue = window_request_issue(source, enabled, hwnd, pid, binding_id)
        if issue:
            return dict(result, ok=False, phase="error", error=issue)
        binding = {"hwnd": hwnd, "pid": pid}
        if binding_id is not None:
            binding["bindingId"] = binding_id
        result.update(binding)
        expected = ""  # identity is the verified HWND/PID, not an audio endpoint name
    elif modern_game and selector != "synthetic" and not (numeric and expected and enabled is True):
        return dict(result, ok=False, phase="error",
                    error="game capture requires a verified window or an enabled named virtual input")
    elif selector not in ("default", "loopback", "synthetic") and not numeric:
        return dict(result, ok=False, phase="error", error="invalid capture source: " + selector)
    with STATE_LOCK:
        if revision is not None and revision != STOP_REVISION["legacy" if legacy else name]:
            return dict(result, ok=False, phase="stopped", error="capture cancelled")
        existing = STATE if legacy else CHANNELS.get(name)
        other_game = CHANNELS.get("game") if legacy else STATE
        if name == "game" and _active(other_game):
            return dict(result, ok=False, phase="error", error="game is already active through the other capture API")
        already = _active(existing)
        if already:
            state = existing
            if state["source"] != selector or state["expected_name"] != expected or state["binding"] != binding:
                return dict(result, ok=False, phase="error", error="stop this channel before changing its source or target")
        else:
            state = blank_state()
            state.update(source=selector, expected_name=expected, started_at=time.time(), phase="starting", binding=binding)
            if window:
                state["window_stream"] = WindowPcmStream(window_audio_helper, hwnd, pid,
                                                         lambda error: fail_window(state, error),
                                                         dotnet=window_audio_dotnet)
            if legacy:
                STATE = state
                CHANNELS.pop("game", None)
            else:
                CHANNELS[name] = state
                if name == "game":
                    STATE = blank_state()
            ASR.attach(name, state["stop"], binding=binding)
            # CED is game-only; all channels still publish labeled level/feature updates.
            state["sound_tagger"] = tagger if name == "game" else None
            thread = threading.Thread(target=capture_loop, args=(name, state, state["sound_tagger"]), daemon=True)
            state["thread"] = thread
            thread.start()
    ready = state["ready"].wait(timeout=WINDOW_READY_SEC if window else 1.0)
    with STATE_LOCK:
        if not ready and not state["running"] and not state["stop"].is_set():
            state["error"] = "window audio helper ready timed out" if window else "capture device open timed out"
            _stop_state(name, state)
        if state["running"]:
            return dict(result, ok=True, phase=state["phase"], already=already, device=state["device"])
        reply = dict(result, ok=False, phase=state["phase"], error=state["error"] or "capture cancelled")
    if window:
        _wait_for_capture_close([state])
    return reply


def stop_channel(name, *, legacy=False):
    if name not in CHANNEL_NAMES:
        return {"ok": False, "channel": str(name), "error": "unknown channel: " + str(name)}
    with STATE_LOCK:
        STOP_REVISION["legacy" if legacy else name] += 1
        state = STATE if legacy else CHANNELS.get(name)
        if state is not None:
            _stop_state(name, state)
    if state is not None:
        _wait_for_capture_close([state])
    return {"ok": True, "channel": name}


def _wait_for_capture_close(states):
    # Give normal 50 ms reads time to close before a subsequent start opens the
    # same device. A hung driver cannot prevent stop from retiring its token.
    states = list(states)
    for state in states:
        window_stream = state["window_stream"]
        if window_stream is not None:
            window_stream.close()
    deadline = time.monotonic() + 0.3
    for state in states:
        thread = state["thread"]
        if thread is not None:
            thread.join(timeout=max(0, deadline - time.monotonic()))


def stop_all_channels():
    with STATE_LOCK:
        states = list(CHANNELS.items())
        for name in CHANNEL_NAMES:
            STOP_REVISION[name] += 1
        for name, state in states:
            _stop_state(name, state)
    _wait_for_capture_close(state for _, state in states)
    return [{"ok": True, "channel": name} for name, _ in states]


def channel_status():
    """One stable, source-labeled status per attempted channel."""
    with STATE_LOCK:
        states = dict(CHANNELS)
        if STATE["thread"] is not None:
            states["game"] = STATE
        return [{
            "channel": name, "running": state["running"], "phase": state["phase"], "source": state["source"],
            **state["binding"],
            "device": state["device"], "startedAt": state["started_at"], "lastError": state["error"],
            "events": len(state["events"]), "frames": state["frames"],
            "level": state["latest"] if state["running"] else None,
        } for name in CHANNEL_NAMES if (state := states.get(name)) is not None]


def acoustic_poll(since):
    """Take the merged rows and their global cursor under one lock."""
    with STATE_LOCK:
        events = sorted((event for state in [STATE, *CHANNELS.values()] for event in state["events"]
                         if event["id"] > since), key=lambda event: event["id"])
        channels = channel_status()
        return {"events": events, "running": any(item["running"] for item in channels),
                "nextId": EVENT_ID["value"], "device": STATE["device"],
                "error": STATE["error"], "channels": channels}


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
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            return body if isinstance(body, dict) else {}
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
                payload["channels"] = channel_status()
                payload["audioProtocol"] = 2
                payload["running"] = any(row["running"] for row in payload["channels"])
                game_state = CHANNELS.get("game", STATE)
                sound_error = game_state.get("sound_error")
                tagger = game_state.get("sound_tagger") if game_state["running"] else None
            payload["sound"] = tagger.status() if tagger is not None else {"engine": "off", "ready": False}
            payload["sound"].update(channel="game", error=sound_error or payload["sound"].get("error") or "")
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
            self._json(200, acoustic_poll(since))
            return
        if path == "/level":
            with STATE_LOCK:
                # Keep the existing single meter scoped to game, rather than
                # silently presenting desktop or microphone levels as game.
                state = CHANNELS.get("game", STATE)
                latest = state["latest"]
                running = state["running"]
                device = state["device"]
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
            events, status = ASR.poll(since, deferred=False)
            self._json(200, {"events": events, "status": status})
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
            segments, status = ASR.poll(since, deferred=True)
            self._json(200, {"segments": segments, "status": status})
            return
        self._json(404, {"error": "unknown path"})

    def do_POST(self):  # noqa: N802
        path = self.path.partition("?")[0]
        if path == "/start":
            body = self._body()
            selector = body.get("device", "loopback")
            with STATE_LOCK:
                revision = STOP_REVISION["legacy"]
            # The sound tagger is configured before capture starts: loading a
            # model mid-stream would drop the first second of audio.
            sound, tagger = configure_sound(bool(body.get("soundTags")), body.get("soundModel"))
            # A machine with no capture device must get a JSON error, not a
            # dropped connection: the old path let the exception escape do_POST.
            try:
                result = start_channel("game", selector, expected_name=body.get("deviceName"),
                                       legacy=True, tagger=tagger, revision=revision)
            except Exception as exc:  # noqa: BLE001 - report, never kill the handler
                result = {"ok": False, "error": str(exc)}
            result["sound"] = sound
            self._json(200, result)
            return
        if path == "/channels/start":
            body = self._body()
            wanted = body.get("channels")
            if "channels" not in body:
                wanted = [body]
            if not isinstance(wanted, list):
                self._json(200, {"ok": False, "error": "channels must be an array", "results": []})
                return
            with STATE_LOCK:
                revisions = dict(STOP_REVISION)
            window_token = getattr(self.server, "window_audio_token", b"")
            supplied_token = self.headers.get("x-fgc-window-audio-token", "").encode("latin-1")
            window_authorized = not window_token or hmac.compare_digest(supplied_token, window_token)
            game_enabled = any(isinstance(item, dict) and item.get("channel") == "game"
                               and item.get("enabled") is not False
                               and (item.get("source") != "window" or window_authorized) for item in wanted)
            sound, tagger = configure_sound(game_enabled and bool(body.get("soundTags")), body.get("soundModel"))
            results = []
            for item in wanted:
                if not isinstance(item, dict):
                    results.append({"ok": False, "error": "channel item must be an object"})
                    continue
                name = item.get("channel")
                if name == "game" and str(item.get("source") or "window").strip() == "window" and not window_authorized:
                    results.append({"ok": False, "channel": "game", "source": "window", "phase": "error",
                                    "error": "window audio start is not authorized by the Host"})
                    continue
                if item.get("enabled") is False and name in ("desktop", "player"):
                    results.append({"ok": True, "channel": name, "enabled": False})
                    continue
                revision = revisions[name] if isinstance(name, str) and name in CHANNEL_NAMES else None
                results.append(start_channel(name, item.get("source"), expected_name=item.get("deviceName"),
                                             tagger=tagger, revision=revision, hwnd=item.get("hwnd"), pid=item.get("pid"),
                                             enabled=item.get("enabled"), binding_id=item.get("bindingId"),
                                             window_audio_helper=getattr(self.server, "window_audio_helper", None),
                                             window_audio_dotnet=getattr(self.server, "window_audio_dotnet", None)))
            self._json(200, {"ok": all(result["ok"] for result in results), "results": results, "sound": sound})
            return
        if path == "/channels/stop":
            body = self._body()
            wanted = body.get("channels")
            if wanted is not None and not isinstance(wanted, list):
                self._json(200, {"ok": False, "error": "channels must be an array of channel names"})
                return
            results = [stop_channel(name) for name in wanted] if wanted else stop_all_channels()
            self._json(200, {"ok": all(result["ok"] for result in results), "results": results})
            return
        if path == "/stop":
            self._json(200, stop_channel("game", legacy=True))
            return
        if path == "/asr/start":
            self._json(200, ASR.start(self._body()))
            return
        if path == "/asr/stop":
            self._json(200, ASR.stop())
            return
        if path == "/shutdown":
            stop_all_channels()
            stop_channel("game", legacy=True)
            ASR.stop()
            self._json(200, {"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        self._json(404, {"error": "unknown path"})


def main():
    parser = argparse.ArgumentParser(description="Audio feature sidecar for 肥鱼实况")
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--window-audio-helper", metavar="DLL", help="Host-configured native window audio helper")
    parser.add_argument("--window-audio-dotnet", metavar="EXE",
                        help="Host-resolved .NET launcher for the window audio helper")
    parser.add_argument("--parent-pid", type=int, help="exit when this Windows Host process exits")
    args = parser.parse_args()
    if args.parent_pid is not None and os.name == "nt":
        from host_watchdog import watch_host

        if not valid_pid(args.parent_pid) or args.parent_pid == os.getpid():
            parser.error("--parent-pid must identify the Windows Host process")
        try:
            watch_host(args.parent_pid)
        except (OSError, RuntimeError) as error:
            parser.error(f"cannot watch --parent-pid: {error}")
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.window_audio_helper = args.window_audio_helper
    server.window_audio_dotnet = args.window_audio_dotnet
    server.window_audio_token = os.environ.pop("FGC_WINDOW_AUDIO_TOKEN", "").encode("utf-8")
    print(f"[audio] listening on http://{args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_all_channels()
        stop_channel("game", legacy=True)
        ASR.stop()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
