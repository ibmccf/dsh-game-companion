"""
Pluggable speech-to-text backends for the 肥鱼实况 audio channel.

The plugin talks to the sidecar, the sidecar talks to a backend. Swapping engines
is a configuration change, not a code change:

  engine "faster-whisper"  -> local CTranslate2 model (default)
  engine "qwen3-asr"       -> local Qwen3-ASR (reserved, weights not installed yet)
  engine "http-api"        -> any OpenAI-compatible /v1/audio/transcriptions endpoint

Every backend implements `transcribe(pcm_float32_16k) -> {"text", "language", "ms"}`.
The VAD segmenter below is backend-independent: it cuts the stream into utterances
by energy so each backend only sees speech.

Step 2 only needs speech-to-text; emotion/event tags stay in the acoustic layer.
"""

import io
import json
import os
import time
import wave

import numpy as np

SAMPLE_RATE = 16000


def pcm_to_wav_bytes(pcm, sample_rate=SAMPLE_RATE):
    """Wrap mono float32 PCM into a 16-bit WAV file in memory."""
    clipped = np.clip(pcm, -1.0, 1.0)
    int16 = (clipped * 32767.0).astype(np.int16)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(int16.tobytes())
    return buffer.getvalue()


class Segmenter:
    """Energy VAD with hangover, minimum and maximum utterance lengths."""

    def __init__(self, threshold_db=-38.0, hangover_ms=450, min_ms=350, max_ms=12000):
        self.threshold_db = float(threshold_db)
        self.hangover_frames = max(1, int(hangover_ms / 20))
        self.min_frames = max(1, int(min_ms / 20))
        self.max_frames = max(self.min_frames, int(max_ms / 20))
        self.reset()

    def reset(self):
        self.current = []
        self.silence_run = 0
        self.active = False

    def feed(self, pcm):
        """Feed 16 kHz mono float32; return completed utterances as arrays."""
        block_frames = max(1, int(0.02 * SAMPLE_RATE))  # 20 ms hops
        done = []
        for offset in range(0, len(pcm), block_frames):
            hop = pcm[offset:offset + block_frames]
            if len(hop) < block_frames // 2:
                break
            rms = float(np.sqrt(np.mean(hop.astype(np.float32) ** 2)) + 1e-9)
            db = 20.0 * np.log10(rms)
            speech = db >= self.threshold_db
            if speech:
                self.active = True
                self.silence_run = 0
                self.current.append(hop.astype(np.float32))
            else:
                if self.active:
                    self.silence_run += 1
                    self.current.append(hop.astype(np.float32))
                    if self.silence_run >= self.hangover_frames:
                        done.append(self._flush())
            if self.active and len(self.current) >= self.max_frames:
                done.append(self._flush())
        return [segment for segment in done if segment is not None]

    def _flush(self):
        segment = np.concatenate(self.current) if self.current else None
        frames = len(self.current)
        self.active = False
        self.current = []
        self.silence_run = 0
        if segment is None or frames < self.min_frames:
            return None
        return segment


class FasterWhisperBackend:
    """Local CTranslate2 model through faster-whisper."""

    name = "faster-whisper"

    def __init__(self, model="large-v3-turbo", device="cpu", compute_type="int8",
                 language=None, download_root=None, hotwords=None):
        from faster_whisper import WhisperModel
        started = time.time()
        self.model = WhisperModel(
            model,
            device=device,
            compute_type=compute_type,
            download_root=download_root,
        )
        self.load_ms = int((time.time() - started) * 1000)
        self.language = language or None
        self.hotwords = [str(word).strip() for word in (hotwords or []) if str(word).strip()]
        # Whisper has no real vocabulary bias, but an initial prompt steers the
        # decoder towards these names: this is the cheap fix for the 松崎 →
        # 宋奇/宋起/冲击 class of errors seen in the first round.
        self.initial_prompt = "、".join(self.hotwords) if self.hotwords else None

    def transcribe(self, pcm):
        started = time.time()
        kwargs = {
            "language": self.language,
            "vad_filter": False,
            "beam_size": 5,
            "condition_on_previous_text": False,
        }
        if self.initial_prompt:
            kwargs["initial_prompt"] = self.initial_prompt
        if self.hotwords:
            kwargs["hotwords"] = self.hotwords
        try:
            segments, info = self.model.transcribe(pcm, **kwargs)
        except TypeError:
            # Older faster-whisper builds do not accept `hotwords`.
            kwargs.pop("hotwords", None)
            segments, info = self.model.transcribe(pcm, **kwargs)
        text = "".join(segment.text for segment in segments).strip()
        return {
            "text": text,
            "language": getattr(info, "language", "") or "",
            "ms": int((time.time() - started) * 1000),
        }


class HttpApiBackend:
    """Any OpenAI-compatible transcription endpoint (cloud or a LAN server)."""

    name = "http-api"

    def __init__(self, url, model="whisper-1", language=None, api_key_env="ASR_API_KEY", timeout=60):
        self.url = url.rstrip("/")
        self.model = model
        self.language = language or ""
        self.api_key = os.environ.get(api_key_env, "") if api_key_env else ""
        self.timeout = timeout

    def transcribe(self, pcm):
        import urllib.request
        started = time.time()
        boundary = "----dsh-game-companion"
        wav = pcm_to_wav_bytes(pcm)
        parts = []
        fields = {"model": self.model}
        if self.language:
            fields["language"] = self.language
        for key, value in fields.items():
            parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n".encode())
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n"
            f"Content-Type: audio/wav\r\n\r\n".encode() + wav + b"\r\n"
        )
        parts.append(f"--{boundary}--\r\n".encode())
        body = b"".join(parts)
        request = urllib.request.Request(
            self.url + "/audio/transcriptions",
            data=body,
            headers={
                "content-type": f"multipart/form-data; boundary={boundary}",
                **({"authorization": f"Bearer {self.api_key}"} if self.api_key else {}),
            },
        )
        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            payload = json.loads(response.read().decode("utf-8"))
        return {
            "text": str(payload.get("text", "")).strip(),
            "language": self.language or str(payload.get("language", "")),
            "ms": int((time.time() - started) * 1000),
        }


def parse_hotwords(value):
    """Accept 'a,b、c d' / ['a','b'] and return a clean name list."""
    if value is None:
        return []
    if isinstance(value, str):
        raw = value.replace("，", ",").replace("、", ",").replace("；", ",").replace(" ", ",").split(",")
    elif isinstance(value, (list, tuple)):
        raw = [str(item) for item in value]
    else:
        return []
    return [item.strip() for item in raw if str(item).strip()][:20]


def create_backend(config):
    """Build the backend named by the configuration, or raise with a clear error."""
    engine = str(config.get("engine") or "").lower()
    if engine in ("", "off", "none"):
        return None
    language = (config.get("language") or "").strip() or None
    hotwords = parse_hotwords(config.get("hotwords"))
    if engine == "faster-whisper":
        model = (config.get("model") or "large-v3-turbo").strip()
        return FasterWhisperBackend(
            model=model,
            device=(config.get("device") or "cpu").strip(),
            compute_type=(config.get("computeType") or "int8").strip(),
            language=language,
            download_root=(config.get("modelDir") or None),
            hotwords=hotwords,
        )
    if engine == "http-api":
        return HttpApiBackend(
            url=(config.get("apiUrl") or "").strip(),
            model=(config.get("model") or "whisper-1").strip(),
            language=language,
            api_key_env=(config.get("apiKeyEnv") or "").strip(),
        )
    if engine == "qwen3-asr":
        raise ValueError(
            "qwen3-asr backend is reserved but its weights are not installed; "
            "install PyTorch + qwen-asr and implement Qwen3AsrBackend, or pick faster-whisper/http-api"
        )
    raise ValueError(f"unknown ASR engine: {engine}")
