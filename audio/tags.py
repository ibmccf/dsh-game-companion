"""
Hearing tags for one utterance: emotion, acoustic event, and — separately — the
sound events in the room.

Why this exists: the transcribe step answers *what was said*. It does not answer
"was that shouted, or whispered", and it cannot hear a door knock at all. Both are
what a companion actually reacts to, and both are cheap to add:

  SenseVoice-Small (int8 ONNX, ~163 MB, CPU)  -> emotion + speech event + language
  CED mini (ONNX, ~48 MB, CPU)                -> 500+ AudioSet sound labels
  Silero VAD (ONNX, ~2 MB)                    -> is this even speech

All three run locally through sherpa-onnx; none of them replaces faster-whisper,
which stays the transcriber because it is better at the text.

Two rules this module enforces, because they are the difference between "useful
tags" and "confident nonsense":

1. **No tag is better than a guessed tag.** A short clip, a noisy clip, or a
   model that failed to load must produce `unknown`, never a label.
2. **Fabricated text never leaves this layer.** Whisper invents sentences out of
   music and noise (verified on this machine: two seconds of white noise came
   back as a subtitle credit). Those are detected and dropped, not tagged.

Pure functions for the parsing/decision parts so they can be tested without the
models; the two small classes only wrap sherpa-onnx.
"""

import math
import os
import re
import threading
import time

import numpy as np

SAMPLE_RATE = 16000

# ---- SenseVoice vocabulary (read from the model's tokens.txt) --------------
# Emotions the model can emit: <|HAPPY|> etc. Anything else is `unknown`.
EMOTIONS = {
    "HAPPY": "happy",
    "SAD": "sad",
    "ANGRY": "angry",
    "NEUTRAL": "neutral",
    "FEARFUL": "fear",
    "SURPRISED": "surprise",
    "EMO_UNKNOWN": "unknown",
}
# Acoustic events the model labels the *utterance* with.
EVENTS = {
    "Speech": "speech",
    "BGM": "bgm",
    "Applause": "applause",
    "Laughter": "laughter",
    "Cry": "cry",
    "Speech_Noise": "speech_noise",
}

EMOTION_ZH = {
    "happy": "开心",
    "sad": "难过",
    "angry": "生气",
    "neutral": "平静",
    "fear": "害怕",
    "surprise": "惊讶",
    "unknown": "无法判断",
}

EVENT_ZH = {
    "speech": "说话",
    "bgm": "背景音乐",
    "applause": "掌声",
    "laughter": "笑声",
    "cry": "哭声",
    "speech_noise": "含噪人声",
}

# Text a transcriber invents when there is no speech. Kept tight on purpose:
# every entry here was seen in the wild or is a documented Whisper artifact.
#
# The four entries marked "12-05" come from the 2026-12-05 review session: this
# list missed all 38 fabricated credit lines that session produced, because the
# patterns covered "字幕由/字幕组/感谢观看" while the video actually carried
# "字幕志愿者 <name>" and "谢谢观看". Each was checked against the whole session's
# 339 transcripts before being added: the first two cover the 38 with 0 false
# positives, the other two are watermark variants from the same video.
ARTIFACT_PATTERNS = [
    re.compile(r"字幕由", re.I),
    re.compile(r"字幕组", re.I),
    re.compile(r"字幕[:：]\s*$", re.I),
    re.compile(r"感谢(观看|收看|聆听)", re.I),
    # 12-05: "字幕志愿者 杨茜茜" / "中文字幕志愿者 李宗盛" — 35 of the 38.
    re.compile(r"字幕志愿者", re.I),
    # 12-05: "谢谢观看" — the other 3. "感谢观看" above does not match it.
    re.compile(r"谢谢(观看|收看)", re.I),
    # 12-05: "中文字幕——YK", a credit-line variant from the same video.
    re.compile(r"中文字幕[—–\-]", re.I),
    # 12-05: "未经许可,不得翻唱或使用" — the video's own reuse notice.
    re.compile(r"未经许可.{0,4}不得", re.I),
    re.compile(r"请?不吝.{0,6}(点赞|订阅|转发|打赏)", re.I),
    re.compile(r"点赞.{0,4}(订阅|关注).{0,4}(转发|打赏)?", re.I),
    re.compile(r"明镜与点点", re.I),
    re.compile(r"amara\.org", re.I),
    re.compile(r"subtitles?\s+(by|provided)", re.I),
    re.compile(r"yoyo\s*television", re.I),
    re.compile(r"thanks?\s+for\s+watching", re.I),
    re.compile(r"www\.[a-z0-9.-]+\.(com|cn|net)", re.I),
    re.compile(r"^\s*[\W_]*\s*$", re.I),
]

# AudioSet labels worth putting in the timeline. Everything else the tagger
# scores (speech variants, room tone, generic music) is already covered by the
# utterance's own event tag, and repeating it would drown the signal.
INTERESTING_SOUNDS = (
    "knock", "door", "footstep", "footsteps", "slam", "creak", "rustl", "tap",
    "glass", "break", "crash", "explosion", "gun", "shot", "siren", "alarm",
    "bell", "telephone", "ringtone", "scream", "shout", "whisper", "laugh",
    "cry", "sob", "baby", "breath", "sigh", "groan", "cough", "sneeze",
    "thunder", "rain", "wind", "water", "drip", "fire", "heartbeat", "engine",
    "clang", "clatter", "crowd", "applause", "chime", "beep", "static",
    # Animals matter in a story game: a cat meowing off-screen is a clue.
    "cat", "meow", "dog", "bark", "animal", "bird", "horse", "insect",
)


def _flat_tag(raw):
    """`<|FEARFUL|>` -> `FEARFUL`; anything not in angle brackets -> ''."""
    text = str(raw or "").strip()
    match = re.fullmatch(r"<\|\s*([A-Za-z_]+)\s*\|>", text)
    return match.group(1) if match else ""


def emotion_of(raw):
    """Map a SenseVoice emotion tag to a stable lowercase label."""
    return EMOTIONS.get(_flat_tag(raw), "unknown")


def event_of(raw):
    """Map a SenseVoice acoustic-event tag to a stable lowercase label."""
    return EVENTS.get(_flat_tag(raw), "unknown")


def _cjk_ratio(text):
    if not text:
        return 0.0
    cjk = len(re.findall(r"[\u4e00-\u9fff]", text))
    return cjk / max(1, len(text))


def is_artifact(text, dur_sec):
    """
    Does this transcript look fabricated rather than spoken?

    Three signals, all cheap and all conservative:

    - a known watermark/credit phrase,
    - the same character or short n-gram looping many times (the classic
      Whisper failure on music),
    - more than ~10 characters per second, which no human dialogue reaches.

    A genuine very short line ("谁？") is *not* an artifact — it must survive.
    """
    value = str(text or "").strip()
    if value == "":
        return True
    for pattern in ARTIFACT_PATTERNS:
        if pattern.search(value):
            return True
    if len(value) >= 12:
        for size in (1, 2, 3):
            counts = {}
            for index in range(0, len(value) - size + 1):
                piece = value[index:index + size]
                counts[piece] = counts.get(piece, 0) + 1
            if counts and max(counts.values()) >= 8 and max(counts.values()) / max(1, len(value) / size) > 0.5:
                return True
    duration = float(dur_sec or 0.0)
    if duration >= 1.5 and len(value) / duration > 10 and _cjk_ratio(value) > 0.5:
        return True
    return False


def prosody(pcm, rate=SAMPLE_RATE):
    """Cheap loudness/shape features of one utterance, no model involved."""
    samples = np.asarray(pcm, dtype=np.float32).reshape(-1)
    if samples.size == 0:
        return {"db": -90.0, "zcr": 0.0, "envCv": 0.0}
    rms = float(np.sqrt(np.mean(samples ** 2)) + 1e-9)
    db = 20.0 * math.log10(rms)
    signs = np.signbit(samples)
    zcr = float(np.mean(signs[1:] != signs[:-1])) if samples.size > 1 else 0.0
    frame = max(1, int(0.05 * rate))
    envelope = []
    for start in range(0, samples.size, frame):
        block = samples[start:start + frame]
        if block.size:
            envelope.append(float(np.sqrt(np.mean(block ** 2)) + 1e-9))
    mean = float(np.mean(envelope)) if envelope else 0.0
    env_cv = float(np.std(envelope) / mean) if mean > 0 else 0.0
    return {"db": round(db, 1), "zcr": round(zcr, 3), "envCv": round(env_cv, 2)}


def voice_style(features, dur_sec, baseline_db=None):
    """
    Coarse delivery hint: shouted / quiet / uneven / soft / calm / unknown.

    Loudness is judged **relative to the last few lines**, not against a fixed
    number: a game mix sits around -20 dB, so an absolute "louder than -18 dB is
    shouting" rule calls every normal line a shout (measured on a narration clip
    at -14 dB). With a baseline, shouting means "+6 dB over the recent median".

    Under a second the answer is `unknown` — the guide is right that 200 ms of
    "啊" cannot tell fear from surprise.
    """
    if float(dur_sec or 0) < 1.0:
        return "unknown"
    db = float(features.get("db", -90))
    zcr = float(features.get("zcr", 0))
    env_cv = float(features.get("envCv", 0))
    baseline = None
    if baseline_db is not None and float(baseline_db) > -80:
        baseline = float(baseline_db)
    if baseline is not None:
        # Shouting is loudness *relative to this mix*, never an absolute number.
        if db >= max(-18.0, baseline + 6.0) and zcr < 0.3:
            return "shout"
        if db <= baseline - 8.0:
            return "quiet"
        if env_cv >= 0.9:
            return "uneven"
        if db <= baseline - 4.0:
            return "soft"
        return "calm"
    # No baseline yet (the first line of a session): loudness alone is not
    # evidence, so the only thing worth claiming is "quiet". A wrong 「喊」 on
    # line one is worse than no hint at all.
    if db <= -36.0:
        return "quiet"
    return "calm"


def interesting_sound(name, score, floor=0.35):
    """Is this AudioSet label worth a timeline entry?"""
    if score is None or float(score) < floor:
        return False
    lowered = str(name or "").lower()
    return any(key in lowered for key in INTERESTING_SOUNDS)


class SenseVoiceTagger:
    """Per-utterance emotion + acoustic event, through sherpa-onnx."""

    name = "sensevoice"

    def __init__(self, model_dir, num_threads=2, language="auto"):
        self.error = ""
        self.recognizer = None
        self.load_ms = 0
        self.tagged = 0
        self.last_ms = 0
        self.model_dir = str(model_dir or "")
        if not self.model_dir or not os.path.isdir(self.model_dir):
            self.error = "sensevoice model dir not found"
            return
        model = os.path.join(self.model_dir, "model.int8.onnx")
        if not os.path.exists(model):
            model = os.path.join(self.model_dir, "model.onnx")
        tokens = os.path.join(self.model_dir, "tokens.txt")
        if not os.path.exists(model) or not os.path.exists(tokens):
            self.error = "sensevoice model files missing"
            return
        try:
            import sherpa_onnx  # noqa: PLC0415 - optional dependency
        except Exception as exc:  # noqa: BLE001
            self.error = f"sherpa-onnx is not importable: {exc}"
            return
        started = time.time()
        try:
            self.recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                model=model,
                tokens=tokens,
                num_threads=int(num_threads or 2),
                use_itn=True,
                language=language or "auto",
                debug=False,
            )
        except Exception as exc:  # noqa: BLE001
            self.error = f"sensevoice failed to load: {exc}"
            return
        self.load_ms = int((time.time() - started) * 1000)

    def available(self):
        return self.recognizer is not None

    def tag(self, pcm, rate=SAMPLE_RATE):
        """Return {emotion, event, language, text} or {} when unavailable."""
        if self.recognizer is None:
            return {}
        started = time.time()
        stream = self.recognizer.create_stream()
        stream.accept_waveform(rate, np.asarray(pcm, dtype=np.float32))
        self.recognizer.decode_stream(stream)
        result = stream.result
        self.tagged += 1
        self.last_ms = int((time.time() - started) * 1000)
        return {
            "emotion": emotion_of(getattr(result, "emotion", "")),
            "event": event_of(getattr(result, "event", "")),
            "language": str(getattr(result, "lang", "")).strip("<>|"),
            "text": str(getattr(result, "text", "")).strip(),
            "ms": self.last_ms,
        }

    def status(self):
        return {
            "engine": self.name,
            "ready": self.available(),
            "error": self.error,
            "loadMs": self.load_ms,
            "lastMs": self.last_ms,
            "tagged": self.tagged,
        }


class CedTagger:
    """AudioSet sound events over a rolling window, through sherpa-onnx."""

    name = "ced"

    def __init__(self, model_dir, num_threads=1, top_k=5):
        self.error = ""
        self.tagger = None
        self.load_ms = 0
        self.runs = 0
        self.last_ms = 0
        self.labels = []
        self.model_dir = str(model_dir or "")
        if not self.model_dir or not os.path.isdir(self.model_dir):
            self.error = "sound model dir not found"
            return
        model = os.path.join(self.model_dir, "model.int8.onnx")
        if not os.path.exists(model):
            model = os.path.join(self.model_dir, "model.onnx")
        labels = os.path.join(self.model_dir, "class_labels_indices.csv")
        if not os.path.exists(model) or not os.path.exists(labels):
            self.error = "sound model files missing"
            return
        try:
            import sherpa_onnx  # noqa: PLC0415 - optional dependency
        except Exception as exc:  # noqa: BLE001
            self.error = f"sherpa-onnx is not importable: {exc}"
            return
        started = time.time()
        try:
            config = sherpa_onnx.AudioTaggingConfig(
                model=sherpa_onnx.AudioTaggingModelConfig(
                    ced=model,
                    num_threads=int(num_threads or 1),
                    debug=False,
                    provider="cpu",
                ),
                labels=labels,
                top_k=int(top_k or 5),
            )
            self.tagger = sherpa_onnx.AudioTagging(config)
        except Exception as exc:  # noqa: BLE001
            self.error = f"sound tagger failed to load: {exc}"
            return
        self.load_ms = int((time.time() - started) * 1000)

    def available(self):
        return self.tagger is not None

    def tag(self, pcm, rate=SAMPLE_RATE):
        """Return [{name, prob}] for the interesting labels only."""
        if self.tagger is None:
            return []
        started = time.time()
        stream = self.tagger.create_stream()
        stream.accept_waveform(rate, np.asarray(pcm, dtype=np.float32))
        events = self.tagger.compute(stream) or []
        self.runs += 1
        self.last_ms = int((time.time() - started) * 1000)
        found = []
        for item in events:
            name = str(getattr(item, "name", "") or "")
            prob = float(getattr(item, "prob", 0.0) or 0.0)
            if interesting_sound(name, prob):
                found.append({"name": name, "prob": round(prob, 3)})
        self.labels = found
        return found

    def status(self):
        return {
            "engine": self.name,
            "ready": self.available(),
            "error": self.error,
            "loadMs": self.load_ms,
            "lastMs": self.last_ms,
            "runs": self.runs,
            "labels": [item["name"] for item in self.labels],
        }


def default_model_dir(root, name):
    return os.path.join(root, "asr", "models", name)
