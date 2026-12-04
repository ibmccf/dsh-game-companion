"""
RapidOCR sidecar for the 肥鱼实况 plugin.

Why a separate process: the plugin is installed into the DSH profile as a
`link:` bundle, so pnpm does not install its npm dependencies — a native Node
binding is not an option. This service keeps the heavy OCR stack (onnxruntime,
opencv, PP-OCR models) in a Python venv the plugin owns, and speaks a tiny local
HTTP protocol:

  GET  /health                     -> {"ok": true, "engine": "rapidocr", ...}
  POST /ocr   (raw PNG/JPEG body)  -> {"lines": [{"text", "y", "score"}], "ms", "w", "h"}
  POST /shutdown                   -> {"ok": true}

Only 127.0.0.1 is bound. Models ship inside the rapidocr wheel, so no network is
needed at runtime.
"""

import argparse
import json
import logging
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault("PYTHONUTF8", "1")

# rapidocr logs at INFO for every model; keep the service quiet.
logging.getLogger("RapidOCR").setLevel(logging.ERROR)
logging.getLogger("RapidOCR").propagate = False

_ERRORS = []


def load_engine():
    """Import and warm the engine once. Returns (engine, load_ms)."""
    started = time.time()
    try:
        from rapidocr import RapidOCR
    except Exception as exc:  # noqa: BLE001 - surfaced to the plugin as text
        raise RuntimeError(f"rapidocr is not importable in this venv: {exc}") from exc
    engine = RapidOCR()
    # Warm one tiny image so the first real request does not pay model init.
    try:
        import numpy as np
        engine(np.zeros((32, 96, 3), dtype=np.uint8))
    except Exception:  # noqa: BLE001 - warmup is best effort
        pass
    return engine, int((time.time() - started) * 1000)


def decode_image(data):
    """Decode PNG/JPEG bytes into a BGR numpy array, or raise ValueError."""
    import cv2
    import numpy as np
    buffer = np.frombuffer(data, dtype=np.uint8)
    image = cv2.imdecode(buffer, cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("body is not a decodable PNG/JPEG image")
    return image


def raw_lines(result):
    """Pull (text, absolute pixel centre, score) out of a rapidocr result."""
    texts = getattr(result, "txts", None) or []
    scores = getattr(result, "scores", None) or []
    boxes = getattr(result, "boxes", None)
    out = []
    for index, text in enumerate(texts):
        if not text:
            continue
        centre = None
        if boxes is not None and index < len(boxes):
            try:
                ys = [float(point[1]) for point in boxes[index]]
                centre = (min(ys) + max(ys)) / 2
            except Exception:  # noqa: BLE001 - geometry is optional
                centre = None
        score = None
        if index < len(scores):
            try:
                score = round(float(scores[index]), 4)
            except Exception:  # noqa: BLE001
                score = None
        out.append({"text": text, "centre": centre, "score": score})
    return out


def lines_from_result(result, height):
    """Normalise a rapidocr result into [{text, y, score}]."""
    lines = []
    for item in raw_lines(result):
        centre = item["centre"]
        y = round(centre / height, 3) if (centre is not None and height) else None
        lines.append({"text": item["text"], "y": y, "score": item["score"]})
    return lines


def stack_bands(images, gap=24):
    """
    Stack framed crops vertically so **one** OCR call reads several moments.

    A single call costs a fixed ~1-3 s regardless of image height, while a
    subtitle line lives for ~2.6 s, so reading three moments at once is the only
    way to keep up without paying three times. Returns (stack, offsets) where
    offsets[i] is the y of image i's first row in the stack.
    """
    import cv2
    import numpy as np
    width = max(image.shape[1] for image in images)
    parts = []
    offsets = []
    cursor = 0
    for image in images:
        if image.shape[1] != width:
            scale = width / image.shape[1]
            image = cv2.resize(image, (width, max(1, int(round(image.shape[0] * scale)))),
                               interpolation=cv2.INTER_AREA)
        offsets.append(cursor)
        parts.append(image)
        cursor += image.shape[0] + gap
    height = max(1, cursor - gap)
    canvas = np.zeros((height, width, 3), dtype=parts[0].dtype)
    for index, image in enumerate(parts):
        top = offsets[index]
        canvas[top:top + image.shape[0], :, :] = image
    return canvas, offsets


def compose_grid(images, cols=None):
    """Even grid contact sheet: nearest-neighbour cells, near-square layout."""
    import cv2
    import numpy as np
    count = len(images)
    if count <= 1:
        return images[0]
    if cols is None:
        cols = 2 if count <= 4 else 3
    cols = max(1, min(int(cols), count))
    rows = (count + cols - 1) // cols
    cell_w = min(image.shape[1] for image in images)
    cell_h = min(image.shape[0] for image in images)
    canvas = np.zeros((rows * cell_h, cols * cell_w, 3), dtype=images[0].dtype)
    for index, image in enumerate(images):
        cell = cv2.resize(image, (cell_w, cell_h), interpolation=cv2.INTER_NEAREST)
        row, col = divmod(index, cols)
        canvas[row * cell_h:(row + 1) * cell_h, col * cell_w:(col + 1) * cell_w, :] = cell
    return canvas


class Handler(BaseHTTPRequestHandler):
    server_version = "dsh-game-companion-ocr/1.0"
    engine = None
    load_ms = None

    def log_message(self, fmt, *args):  # noqa: A003 - silence per-request logging
        pass

    def _json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _png(self, image):
        import cv2
        ok, buffer = cv2.imencode(".png", image)
        if not ok:
            self._json(500, {"error": "could not encode the composite PNG"})
            return
        body = buffer.tobytes()
        self.send_response(200)
        self.send_header("content-type", "image/png")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json_body(self, limit=96 * 1024 * 1024):
        length = int(self.headers.get("content-length") or 0)
        if length <= 0 or length > limit:
            raise ValueError("body must be JSON under 96 MiB")
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _images(self, payload):
        import base64
        items = payload.get("images") or []
        if not isinstance(items, list) or not items:
            raise ValueError("images must be a non-empty array of base64 PNG/JPEG strings")
        if len(items) > 9:
            raise ValueError("at most 9 images per request")
        return [decode_image(base64.b64decode(item)) for item in items]

    def do_GET(self):  # noqa: N802 - http.server API
        if self.path.split("?")[0] == "/health":
            self._json(200, {
                "ok": self.engine is not None,
                "engine": "rapidocr",
                "loadMs": self.load_ms,
                "pid": os.getpid(),
            })
            return
        self._json(404, {"error": "unknown path"})

    def do_POST(self):  # noqa: N802 - http.server API
        path = self.path.split("?")[0]
        if path == "/shutdown":
            self._json(200, {"ok": True})
            # Shut down after the response is flushed.
            import threading
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        if path != "/ocr":
            if path in ("/ocr-batch", "/sheet"):
                try:
                    payload = self._json_body()
                    images = self._images(payload)
                except Exception as exc:  # noqa: BLE001 - bad request, say why
                    self._json(400, {"error": str(exc)})
                    return
                try:
                    started = time.time()
                    if path == "/sheet":
                        cols = payload.get("cols")
                        sheet = compose_grid(images, int(cols) if isinstance(cols, (int, float)) else None)
                        self._png(sheet)
                        return
                    gap = payload.get("gap")
                    stack, offsets = stack_bands(images, int(gap) if isinstance(gap, (int, float)) else 24)
                    result = self.engine(stack)
                    ms = int((time.time() - started) * 1000)
                    heights = [image.shape[0] for image in images]
                    lines = []
                    for item in raw_lines(result):
                        centre = item["centre"]
                        index = 0
                        local = None
                        if centre is not None:
                            for candidate, offset in enumerate(offsets):
                                if offset <= centre < offset + heights[candidate]:
                                    index = candidate
                                    local = round((centre - offset) / heights[candidate], 3)
                                    break
                            else:
                                index = len(offsets) - 1 if centre >= offsets[-1] else 0
                                local = None
                        lines.append({
                            "text": item["text"],
                            "y": local,
                            "score": item["score"],
                            "i": index,
                        })
                    self._json(200, {
                        "lines": lines,
                        "ms": ms,
                        "n": len(images),
                        "w": int(stack.shape[1]),
                        "h": int(stack.shape[0]),
                    })
                    return
                except Exception as exc:  # noqa: BLE001
                    self._json(500, {"error": str(exc)})
                    return
            self._json(404, {"error": "unknown path"})
            return
        try:
            length = int(self.headers.get("content-length") or 0)
            if length <= 0 or length > 64 * 1024 * 1024:
                self._json(400, {"error": "body must be a PNG/JPEG under 64 MiB"})
                return
            data = self.rfile.read(length)
            started = time.time()
            image = decode_image(data)
            height, width = image.shape[0], image.shape[1]
            result = self.engine(image)
            ms = int((time.time() - started) * 1000)
            self._json(200, {
                "lines": lines_from_result(result, height),
                "ms": ms,
                "w": int(width),
                "h": int(height),
            })
        except Exception as exc:  # noqa: BLE001 - report, never crash the server
            self._json(500, {"error": str(exc)})


def main():
    parser = argparse.ArgumentParser(description="RapidOCR sidecar for 肥鱼实况")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()

    try:
        engine, load_ms = load_engine()
    except Exception as exc:  # noqa: BLE001
        print(f"[ocr] engine load failed: {exc}", flush=True)
        return 2

    Handler.engine = engine
    Handler.load_ms = load_ms
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"[ocr] rapidocr ready on http://{args.host}:{args.port} (load {load_ms} ms)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
