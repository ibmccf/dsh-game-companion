"""
Pluggable speech-to-text backends for the 肥鱼实况 audio channel.

The plugin talks to the sidecar, the sidecar talks to a backend. Swapping engines
is a configuration change, not a code change:

  engine "faster-whisper"  -> local CTranslate2 model (default)
  engine "qwen3-asr"       -> local Qwen3-ASR-0.6B (PyTorch)
  engine "http-api"        -> any OpenAI-compatible /v1/audio/transcriptions endpoint
  engine "dsh-speech"      -> deferred: the sidecar only cuts and tags the utterance,
                              the plugin host transcribes it with the Host's own
                              SenseVoice service (see asr_runtime.AsrRuntime)
  engine "deepseek-asr"   -> deferred: the plugin host calls the official DeepSeek ASR API
  engine "qwen-cloud"     -> deferred: the plugin host calls Alibaba Cloud DashScope
                              Qwen ASR (hotwords travel as instant vocabulary)

Every backend implements `transcribe(pcm_float32_16k) -> {"text", "language", "ms"}`.
Deferred engines have no Python backend on purpose: their WAV is handed to the Host, and
`create_backend()` refuses it so a misconfiguration fails loudly instead of
silently transcribing with the wrong engine.
The speech gate below is backend-independent: `SileroGate` decides what counts as
speech (an ONNX model, ~2 MB), and `Segmenter` is the energy fallback for a
profile without that model. It cuts the stream into utterances so each backend
only sees speech.

Step 2 only needs speech-to-text; emotion/event tags stay in the acoustic layer.
"""

import io
import json
import math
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


class SileroGate:
    """
    Segmentation from Silero VAD instead of loudness.

    The energy segmenter cannot tell speech from music, and everything it lets
    through is transcribed: on this machine two seconds of white noise came back
    as a subtitle credit. Silero answers "is this a human voice" per 32 ms frame,
    so the transcriber only sees what it should.

    Same contract as `Segmenter`: `feed(pcm) -> [utterance, ...]`.
    """

    name = "silero"

    def __init__(self, model_path, threshold=0.5, min_silence_ms=250,
                 min_speech_ms=200, max_speech_ms=12000, buffer_seconds=40):
        import sherpa_onnx  # noqa: PLC0415 - optional dependency

        config = sherpa_onnx.VadModelConfig()
        config.silero_vad.model = str(model_path)
        config.silero_vad.threshold = float(threshold)
        config.silero_vad.min_silence_duration = max(0.05, min_silence_ms / 1000.0)
        config.silero_vad.min_speech_duration = max(0.05, min_speech_ms / 1000.0)
        config.silero_vad.max_speech_duration = max(1.0, max_speech_ms / 1000.0)
        config.silero_vad.window_size = 512
        config.sample_rate = SAMPLE_RATE
        config.num_threads = 1
        config.provider = "cpu"
        if not config.validate():
            raise ValueError("silero vad config is not valid")
        self.vad = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=int(buffer_seconds or 40))
        self.threshold = float(threshold)

    def reset(self):
        self.vad.reset()

    def feed(self, pcm):
        """Compatibility API returning samples without their stream positions."""
        return [samples for _, samples in self.feed_positioned(pcm)]

    def feed_positioned(self, pcm):
        """Return (stream sample offset, PCM) for each completed utterance."""
        self.vad.accept_waveform(np.asarray(pcm, dtype=np.float32))
        done = []
        while not self.vad.empty():
            segment = self.vad.front
            done.append((int(segment.start), np.array(segment.samples, dtype=np.float32, copy=True)))
            self.vad.pop()
        return done

    def speech_detected(self):
        """True while the model currently hears a voice (for status/UX)."""
        return bool(self.vad.is_speech_detected())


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
        self.offset = 0
        self.start = 0
        self.tail = np.empty(0, dtype=np.float32)

    def feed(self, pcm):
        """Compatibility API returning samples without their stream positions."""
        return [samples for _, samples in self.feed_positioned(pcm)]

    def feed_positioned(self, pcm):
        """Return (stream sample offset, PCM), retaining partial 20 ms hops."""
        block_frames = int(0.02 * SAMPLE_RATE)
        pcm = np.concatenate([self.tail, pcm]) if self.tail.size else pcm
        end = len(pcm) - len(pcm) % block_frames
        done = []
        for offset in range(0, end, block_frames):
            hop = pcm[offset:offset + block_frames]
            rms = float(np.sqrt(np.mean(hop.astype(np.float32) ** 2)) + 1e-9)
            db = 20.0 * np.log10(rms)
            speech = db >= self.threshold_db
            if speech:
                if not self.active:
                    self.start = self.offset + offset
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
        self.offset += end
        self.tail = pcm[end:].copy()
        return [segment for segment in done if segment is not None]

    def _flush(self):
        segment = np.concatenate(self.current) if self.current else None
        frames = len(self.current)
        self.active = False
        self.current = []
        self.silence_run = 0
        if segment is None or frames < self.min_frames:
            return None
        return self.start, segment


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
            # faster-whisper >= 1.1 types `hotwords` as one string and calls
            # .strip() on whatever it gets; handing it the list raises
            # "'list' object has no attribute 'strip'" on every utterance.
            kwargs["hotwords"] = " ".join(self.hotwords)
        try:
            segments, info = self.model.transcribe(pcm, **kwargs)
        except TypeError:
            # Older faster-whisper builds do not accept `hotwords` at all.
            kwargs.pop("hotwords", None)
            segments, info = self.model.transcribe(pcm, **kwargs)
        parts = []
        logprobs = []
        for segment in segments:
            parts.append(segment.text)
            value = getattr(segment, "avg_logprob", None)
            if isinstance(value, (int, float)) and math.isfinite(value):
                logprobs.append(float(value))
        text = "".join(parts).strip()
        confidence = math.exp(sum(logprobs) / len(logprobs)) if logprobs else 0.0
        return {
            "text": text,
            "language": getattr(info, "language", "") or "",
            "confidence": round(max(0.0, min(1.0, confidence)), 4),
            "ms": int((time.time() - started) * 1000),
        }


class Qwen3AsrBackend:
    """Local, utterance-based Qwen3-ASR via the official Transformers wrapper."""

    name = "qwen3-asr"
    languages = {"zh": "Chinese", "en": "English", "yue": "Cantonese", "ja": "Japanese", "ko": "Korean"}

    def __init__(self, model, device="cpu", language=None, hotwords=None):
        if device not in ("cpu", "cuda"):
            raise ValueError("Qwen3-ASR device must be cpu or cuda")
        if not os.path.isfile(os.path.join(model, "config.json")):
            raise FileNotFoundError(f"Qwen3-ASR model not found: {model}; see docs/INSTALL.md")
        started = time.perf_counter()
        try:
            import torch
            from qwen_asr import Qwen3ASRModel
        except (ImportError, OSError) as exc:
            raise RuntimeError(f"Qwen3-ASR Python dependencies unavailable; see docs/INSTALL.md ({exc})") from exc
        if device == "cuda" and not torch.cuda.is_available():
            raise RuntimeError("Qwen3-ASR CUDA unavailable: install CUDA-enabled PyTorch or select CPU")
        # Keep background CPU inference from using every core while the game runs.
        if device == "cpu":
            torch.set_num_threads(min(4, torch.get_num_threads()))
        self.model = Qwen3ASRModel.from_pretrained(
            model,
            dtype=torch.float16 if device == "cuda" else torch.float32,
            device_map="cuda:0" if device == "cuda" else "cpu",
            local_files_only=True,
            max_inference_batch_size=1,
            max_new_tokens=256,
        )
        raw_language = (language or "").strip()
        self.language = None if raw_language.lower() in ("", "auto") else self.languages.get(raw_language.lower(), raw_language)
        self.context = "、".join(hotwords or [])
        self.load_ms = int((time.perf_counter() - started) * 1000)

    def transcribe(self, pcm):
        started = time.perf_counter()
        result, = self.model.transcribe(
            audio=(pcm, SAMPLE_RATE), language=self.language, context=self.context,
        )
        # The Qwen wrapper reports text and language, not a confidence score.
        return {
            "text": (result.text or "").strip(),
            "language": result.language or "",
            "ms": int((time.perf_counter() - started) * 1000),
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
        result = {
            "text": str(payload.get("text", "")).strip(),
            "language": self.language or str(payload.get("language", "")),
            "ms": int((time.time() - started) * 1000),
        }
        if "confidence" in payload:
            try:
                confidence = float(payload.get("confidence", 0.0) or 0.0)
            except (TypeError, ValueError):
                confidence = 0.0
            result["confidence"] = round(max(0.0, min(1.0, confidence)), 4)
        return result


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


def create_segmenter(config):
    """
    Pick the speech gate.

    Silero when its ONNX file is present (`vadEngine: auto`): it is the only thing
    here that can tell a voice from a loud soundtrack, and everything the gate
    lets through gets transcribed — including the nonsense Whisper invents from
    music. Falls back to the energy segmenter, and says why, when the model or the
    wheel is missing, so a profile without the extra 2 MB still records something.
    """
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    engine = str(config.get("vadEngine") or "auto").lower()
    model = str(config.get("vadModel") or "").strip()
    if model == "":
        model = os.path.join(root, "asr", "models", "silero_vad_v4.onnx")
    energy = Segmenter(
        threshold_db=float(config.get("vadThreshold") or -42.0),
        hangover_ms=int(config.get("vadHangoverMs") or 450),
    )
    if engine == "energy":
        return energy, ""
    if not os.path.exists(model):
        return energy, "silero model not found, using energy VAD"
    try:
        gate = SileroGate(
            model,
            threshold=float(config.get("vadSpeechThreshold") or 0.5),
            min_silence_ms=int(config.get("vadMinSilenceMs") or 250),
            min_speech_ms=int(config.get("vadMinSpeechMs") or 200),
            max_speech_ms=int(config.get("vadMaxSpeechMs") or 12000),
        )
        return gate, ""
    except Exception as exc:  # noqa: BLE001 - degrade to energy, keep the reason
        return energy, f"silero VAD unavailable ({exc}), using energy VAD"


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
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        model = str(config.get("model") or "").strip()
        return Qwen3AsrBackend(
            model=model or os.path.join(root, "asr", "models", "Qwen3-ASR-0.6B"),
            device=str(config.get("device") or "cpu").strip().lower(),
            language=language,
            hotwords=hotwords,
        )
    if engine in ("dsh-speech", "deepseek-asr", "qwen-cloud"):
        raise ValueError(
            f"{engine} is transcribed by the plugin host, not by this sidecar; "
            "the sidecar should only cut and tag utterances for it"
        )
    raise ValueError(f"unknown ASR engine: {engine}")
