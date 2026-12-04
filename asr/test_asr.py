import json, os, sys, time, wave

os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

wav_path = sys.argv[1]
model_dir = sys.argv[2] if len(sys.argv) > 2 else None
with wave.open(wav_path, "rb") as f:
    duration = f.getnframes() / float(f.getframerate())

from faster_whisper import WhisperModel

t0 = time.time()
model = WhisperModel("large-v3-turbo", device="cpu", compute_type="int8", download_root=model_dir)
load = time.time() - t0

t1 = time.time()
segments, info = model.transcribe(wav_path, language="zh", vad_filter=True, beam_size=5)
text = "".join(seg.text for seg in segments)
elapsed = time.time() - t1
print(json.dumps({
    "audioSec": round(duration, 2),
    "loadSec": round(load, 2),
    "inferSec": round(elapsed, 2),
    "rtf": round(elapsed / duration, 3),
    "language": info.language,
    "text": text.strip(),
}, ensure_ascii=False))
