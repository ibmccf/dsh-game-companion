"""Download and verify RapidOCR 3.10.0's PP-OCRv6 Medium recognizer."""

import hashlib
from pathlib import Path
import shutil
import tempfile
from urllib.request import urlopen

MODEL_PATH = Path(__file__).resolve().parent / "models" / "PP-OCRv6_rec_medium.onnx"
MODEL_SHA256 = "eef444829dbbe18d7fea59a3f6eb75647518d2b3a9568d27c92e42940204894b"
MODEL_URL = (
    "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/"
    "onnx/PP-OCRv6/rec/PP-OCRv6_rec_medium.onnx"
)


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as model:
        for chunk in iter(lambda: model.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main():
    if MODEL_PATH.is_file() and sha256(MODEL_PATH) == MODEL_SHA256:
        print(f"Verified existing {MODEL_PATH}")
        return
    MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=MODEL_PATH.parent) as staging:
        partial = Path(staging) / MODEL_PATH.name
        with urlopen(MODEL_URL, timeout=60) as source, partial.open("wb") as target:
            shutil.copyfileobj(source, target)
        if sha256(partial) != MODEL_SHA256:
            raise RuntimeError("Downloaded PP-OCRv6 Medium recognizer failed SHA-256 verification")
        partial.replace(MODEL_PATH)
    print(f"Downloaded and verified {MODEL_PATH} ({MODEL_PATH.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
