"""
RapidOCR sidecar for the 肥鱼实况 plugin.

Why a separate process: the plugin is installed into the DSH profile as a
`link:` bundle, so pnpm does not install its npm dependencies — a native Node
binding is not an option. This service keeps the heavy OCR stack (onnxruntime,
opencv, PP-OCR models) in a Python venv the plugin owns, and speaks a tiny local
HTTP protocol:

  GET  /health                     -> {"ok", "engine", "quality", "instance", "loadMs", "pid", "error"?}
  POST /ocr   (raw PNG/JPEG body)  -> {"lines": [{"text", "y", "score"}], "ms", "w", "h"}
  POST /ocr-batch (JSON)           -> {"lines": [{"text", "y", "score", "i"}], "ms", "n"}
  POST /ocr-scene (JSON)           -> {"lines", "regions", "full", "ms", "w", "h"}
  POST /sheet (JSON)               -> PNG: labelled contact sheet of several moments
  POST /zoom  (JSON)               -> PNG: one moment, cropped and enlarged
  POST /shutdown                   -> {"ok": true} (matching x-dsh-ocr-shutdown-token header)

`/ocr-scene` takes {image, references?, enhance?}. With no reference frame, or one
whose size differs from the image, it reads the whole frame; otherwise up to three
references are diffed against it, only the changed regions are cropped out of the
*original* image and read separately, and a frame with more than four regions or
half its area changed falls back to a whole-frame read. Every box is a fraction of
the whole image.

`/sheet` takes {images, cols, labels, maxEdge}; `/zoom` takes {image, rect, maxEdge}.
Both are pure image work — no OCR model is involved, so they answer even when the
engine is slow to warm up.

Binds to 127.0.0.1 by default. Standard uses the RapidOCR defaults. High uses
local PP-OCRv6 Small detection and Medium recognition on ONNX Runtime CPU; run
setup_high_model.py separately to provision the Medium recognizer.
"""

import argparse
import hmac
import json
import logging
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from setup_high_model import MODEL_PATH, MODEL_SHA256, sha256

os.environ.setdefault("PYTHONUTF8", "1")

# rapidocr logs at INFO for every model; keep the service quiet.
logging.getLogger("RapidOCR").setLevel(logging.ERROR)
logging.getLogger("RapidOCR").propagate = False


def verify_model(path, expected_sha256, recovery):
    if not path.is_file() or sha256(path) != expected_sha256:
        raise RuntimeError(f"Missing or invalid OCR model: {path}. {recovery}")
    return str(path)


def load_high_engine(RapidOCR):
    rec_path = verify_model(
        MODEL_PATH, MODEL_SHA256, "Run ocr/setup_high_model.py with the OCR Python interpreter.",
    )
    import cv2
    import numpy as np
    import rapidocr
    from rapidocr import EngineType, ModelType, OCRVersion

    # Use the same detector and classifier shipped by RapidOCR 3.10's wheel.
    # An explicit model_path tells RapidOCR not to resolve or download a model.
    bundled = Path(rapidocr.__file__).resolve().parent / "models"
    install = "Install the RapidOCR 3.10.0 wheel in the OCR venv."
    params = {
        "Det.engine_type": EngineType.ONNXRUNTIME,
        "Det.ocr_version": OCRVersion.PPOCRV6,
        "Det.model_type": ModelType.SMALL,
        "Det.model_path": verify_model(
            bundled / "PP-OCRv6_det_small.onnx",
            "090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f", install,
        ),
        "Cls.engine_type": EngineType.ONNXRUNTIME,
        "Cls.ocr_version": OCRVersion.PPOCRV4,
        "Cls.model_type": ModelType.MOBILE,
        "Cls.model_path": verify_model(
            bundled / "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
            "e47acedf663230f8863ff1ab0e64dd2d82b838fceb5957146dab185a89d6215c", install,
        ),
        "Rec.engine_type": EngineType.ONNXRUNTIME,
        "Rec.ocr_version": OCRVersion.PPOCRV6,
        "Rec.model_type": ModelType.MEDIUM,
        "Rec.model_path": rec_path,
        "Global.log_level": "error",
    }
    params.update({f"EngineConfig.onnxruntime.use_{provider}": False
                   for provider in ("cuda", "dml", "cann", "coreml")})
    engine = RapidOCR(params=params)
    # RapidOCR 3.10's stages are lazy: a blank image only loads detection.
    # Exercise the whole pipeline before reporting high-quality readiness.
    image = np.full((96, 320, 3), 255, dtype=np.uint8)
    cv2.putText(image, "OCR TEST", (20, 64), cv2.FONT_HERSHEY_SIMPLEX, 1.7, (0, 0, 0), 3, cv2.LINE_AA)
    recognized = "".join(engine(image).txts or ())
    if "".join(recognized.split()) != "OCRTEST":
        raise RuntimeError("High-quality RapidOCR failed its startup recognition check")
    return engine


def load_engine(quality="standard"):
    """Import and warm the selected engine once. Returns (engine, load_ms)."""
    started = time.monotonic()
    try:
        from rapidocr import RapidOCR
    except Exception as exc:  # noqa: BLE001 - surfaced to the plugin as text
        raise RuntimeError(f"rapidocr is not importable in this venv: {exc}") from exc
    if quality == "high":
        engine = load_high_engine(RapidOCR)
    elif quality == "standard":
        engine = RapidOCR()
        # Preserve the existing default engine and best-effort warmup.
        try:
            import numpy as np
            engine(np.zeros((32, 96, 3), dtype=np.uint8))
        except Exception:  # noqa: BLE001 - warmup is best effort for standard
            pass
    else:
        raise ValueError(f"Unknown OCR quality: {quality}")
    return engine, int((time.monotonic() - started) * 1000)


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
    """Pull (text, absolute pixel centre, score, pixel box) out of a result."""
    texts = getattr(result, "txts", None) or []
    scores = getattr(result, "scores", None) or []
    boxes = getattr(result, "boxes", None)
    out = []
    for index, text in enumerate(texts):
        if not text:
            continue
        centre = None
        box = None
        if boxes is not None and index < len(boxes):
            try:
                # rapidocr hands back four corner points; a caller that wants to
                # map a crop back to the frame only needs the axis-aligned rect.
                points = [(float(point[0]), float(point[1])) for point in boxes[index]]
                xs = [point[0] for point in points]
                ys = [point[1] for point in points]
                box = [min(xs), min(ys), max(xs), max(ys)]
                centre = (box[1] + box[3]) / 2
            except Exception:  # noqa: BLE001 - geometry is optional
                centre = None
                box = None
        score = None
        if index < len(scores):
            try:
                score = round(float(scores[index]), 4)
            except Exception:  # noqa: BLE001
                score = None
        out.append({"text": text, "centre": centre, "score": score, "box": box})
    return out


def lines_from_result(result, height):
    """Normalise a rapidocr result into [{text, y, score}]."""
    lines = []
    for item in raw_lines(result):
        centre = item["centre"]
        y = round(centre / height, 3) if (centre is not None and height) else None
        lines.append({"text": item["text"], "y": y, "score": item["score"]})
    return lines


def scene_regions(image, references):
    """Find changed tiles, then pad the original image crops around the glyphs."""
    import cv2
    import numpy as np

    height, width = image.shape[:2]
    full = (0, 0, width, height)
    if not references or any(reference.shape != image.shape for reference in references):
        return [full], True

    changed = np.zeros((height, width), dtype=bool)
    for reference in references:
        changed |= cv2.absdiff(image, reference).max(axis=2) >= 20

    tile = max(24, min(72, width // 20))
    cols, rows = (width + tile - 1) // tile, (height + tile - 1) // tile
    padded = np.pad(changed, ((0, rows * tile - height), (0, cols * tile - width)))
    counts = padded.reshape(rows, tile, cols, tile).sum(axis=(1, 3))
    hot = (counts >= max(6, tile * tile // 240)).astype('uint8')
    count, _, stats, _ = cv2.connectedComponentsWithStats(hot, connectivity=8)
    if count > 17:
        return [full], True

    regions = []
    pad_x, pad_y = max(48, width // 12), max(22, height // 24)
    for x, y, w, h, _ in stats[1:]:
        left, top = max(0, int(x) * tile - pad_x), max(0, int(y) * tile - pad_y)
        right = min(width, int(x + w) * tile + pad_x)
        bottom = min(height, int(y + h) * tile + pad_y)
        index = 0
        while index < len(regions):
            a, b, c, d = regions[index]
            if left < c and a < right and top < d and b < bottom:
                left, top = min(left, a), min(top, b)
                right, bottom = max(right, c), max(bottom, d)
                regions.pop(index)
                index = 0
            else:
                index += 1
        regions.append((left, top, right, bottom))

    if len(regions) > 4 or sum((r - l) * (b - t) for l, t, r, b in regions) >= width * height * 0.5:
        return [full], True
    return regions, False


def recognize_scene(engine, image, references):
    """
    OCR only the changed parts of a frame, then map boxes back to the frame.

    `scene_regions` answers which pixel rectangles changed; this crops each one
    out of the *original* image (no pixel pruning: a word that did not change
    but sits inside the padded region still needs its unchanged neighbours to be
    read correctly), reads it with one engine call per region, and converts
    rapidocr's crop-local box into fractions of the whole image. `y` is the
    vertical centre of that box, the same convention `/ocr` uses, so existing
    scene parsing keeps working on the returned lines.
    """
    regions, full = scene_regions(image, references)
    height, width = image.shape[:2]
    lines = []
    for left, top, right, bottom in regions:
        result = engine(image[top:bottom, left:right])
        for item in raw_lines(result):
            box = item["box"]
            y = None
            if box is not None:
                x1 = max(0.0, min(1.0, (left + box[0]) / width))
                y1 = max(0.0, min(1.0, (top + box[1]) / height))
                x2 = max(0.0, min(1.0, (left + box[2]) / width))
                y2 = max(0.0, min(1.0, (top + box[3]) / height))
                box = [round(x1, 4), round(y1, 4), round(x2, 4), round(y2, 4)]
                y = round((y1 + y2) / 2, 4)
            lines.append({"text": item["text"], "score": item["score"], "box": box, "y": y})
    return {
        "lines": lines,
        "regions": [[round(left / width, 4), round(top / height, 4),
                     round((right - left) / width, 4), round((bottom - top) / height, 4)]
                    for left, top, right, bottom in regions],
        "full": full,
    }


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


def compose_grid(images, cols=None, labels=None, max_edge=1500):
    """
    Contact sheet: labelled cells in a near-square grid.

    Two decisions differ from a plain tiling:

    * Each cell is resized to a width derived from `max_edge`, not to the
      smallest source width. A 3-column sheet of 1280-wide frames used to come
      out 3840 px wide, which every image consumer then shrinks right back down
      — the labels were burned in before that shrink and the text was lost. So
      the target cell size is chosen first and the label is drawn at that size.
    * Shrinking uses INTER_AREA and growing uses INTER_CUBIC. NEAREST is what
      made small CJK glyphs dissolve into blocks.
    """
    import cv2
    import numpy as np
    count = len(images)
    if count <= 1:
        return images[0]
    if cols is None:
        cols = 2 if count <= 4 else 3
    cols = max(1, min(int(cols), count))
    rows = (count + cols - 1) // cols
    widest = max(image.shape[1] for image in images)
    if max_edge and max_edge > 0:
        row_aspects = [max(image.shape[0] / image.shape[1] for image in images[start:start + cols])
                       for start in range(0, count, cols)]
        cell_w = max(1, int(min(widest, max_edge / max(cols, sum(row_aspects)))))
        # Row heights round independently, so enforce the cap after rounding too.
        while cell_w > 1 and sum(max(1, round(cell_w * aspect)) for aspect in row_aspects) > max_edge:
            cell_w -= 1
    else:
        cell_w = widest

    cells = []
    for image in images:
        height, width = image.shape[0], image.shape[1]
        scale = cell_w / float(width) if width else 1.0
        target_h = max(1, int(round(height * scale)))
        interp = cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC
        cells.append(cv2.resize(image, (cell_w, target_h), interpolation=interp))

    # Rows may differ in height when the sources do; a row uses the tallest cell.
    row_heights = [max(cells[index].shape[0] for index in range(row * cols, min(count, (row + 1) * cols)))
                   for row in range(rows)]
    canvas_h = sum(row_heights)
    canvas = np.zeros((canvas_h, cols * cell_w, 3), dtype=np.uint8)

    # Label strip is a fixed share of the smallest cell, so a short capture does
    # not end up with a label taller than the cell it describes.
    strip = max(14, int(round(min(cell_w, min(row_heights) if row_heights else 1) * 0.07)))
    y = 0
    for row in range(rows):
        for col in range(cols):
            index = row * cols + col
            if index >= count:
                continue
            cell = cells[index]
            top = y + row_heights[row] - cell.shape[0]
            left = col * cell_w
            canvas[top:top + cell.shape[0], left:left + cell.shape[1], :] = cell
            # A thin light seam so two similar frames do not read as one wide cell.
            if col > 0:
                canvas[top:top + cell.shape[0], left:left + 1, :] = 200
            if row > 0:
                canvas[top:top + 1, left:left + cell.shape[1], :] = 200
            text = labels[index] if labels is not None and index < len(labels) else ''
            if text:
                band = min(strip, cell.shape[0])
                y0 = top
                cv2.rectangle(canvas, (left, y0), (left + cell.shape[1], y0 + band), (32, 32, 32), -1)
                scale = max(0.38, min(0.9, band / 26.0))
                cv2.putText(canvas, str(text), (left + 6, y0 + band - max(3, int(band * 0.22))),
                            cv2.FONT_HERSHEY_SIMPLEX, scale, (245, 245, 245), 1, cv2.LINE_AA)
        y += row_heights[row]
    return canvas


def crop_and_scale(image, rect, max_edge=1400):
    """Crop `rect` (fractions of width/height) out of `image` and scale it up."""
    import cv2
    height, width = image.shape[0], image.shape[1]
    x, y, w, h = (float(value) for value in rect)
    if w <= 0 or h <= 0:
        raise ValueError("the zoom rectangle is empty")
    left = max(0, min(width - 1, int(round(x * width))))
    top = max(0, min(height - 1, int(round(y * height))))
    right = min(width, left + max(2, int(round(w * width))))
    bottom = min(height, top + max(2, int(round(h * height))))
    crop = image[top:bottom, left:right]
    if crop.size == 0:
        raise ValueError("the zoom rectangle is outside the image")
    longest = max(crop.shape[0], crop.shape[1])
    if max_edge and longest > 0 and longest < max_edge:
        scale = max_edge / float(longest)
        crop = cv2.resize(crop, (max(1, int(round(crop.shape[1] * scale))), max(1, int(round(crop.shape[0] * scale)))),
                          interpolation=cv2.INTER_CUBIC)
    return crop


def enhance_image(image, enhance=None):
    """
    Make a dark frame readable before OCR.

    Horror games are dim by design: a note on a wall can be legible to a player
    while RapidOCR sees noise. Gamma lifts the mid-tones ('the note is lit by a
    dying lamp') and CLAHE recovers local contrast; both are opt-in and default to
    off, so the ordinary subtitle path is byte-identical to before.
    """
    if not isinstance(enhance, dict) or not enhance:
        return image
    import cv2
    import numpy as np
    out = image
    gamma = enhance.get("gamma")
    if isinstance(gamma, (int, float)) and 0.2 <= float(gamma) <= 3.0 and abs(float(gamma) - 1.0) > 0.01:
        inverse = 1.0 / float(gamma)
        table = np.array([((index / 255.0) ** inverse) * 255 for index in range(256)]).astype("uint8")
        out = cv2.LUT(out, table)
    if enhance.get("clahe") is True:
        lab = cv2.cvtColor(out, cv2.COLOR_BGR2LAB)
        lightness, a, b = cv2.split(lab)
        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
        lightness = clahe.apply(lightness)
        out = cv2.cvtColor(cv2.merge([lightness, a, b]), cv2.COLOR_LAB2BGR)
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "dsh-game-companion-ocr/1.0"

    @property
    def engine(self):
        return self.server.engine_state[0]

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
            # A single snapshot keeps ok, load time and error consistent if
            # the loader finishes just as this handler runs.
            engine, load_ms, error = self.server.engine_state
            self._json(200, {
                "ok": engine is not None,
                "engine": "rapidocr",
                "quality": self.server.quality,
                "instance": self.server.instance,
                "loadMs": load_ms,
                "pid": os.getpid(),
                **({"error": error} if error is not None else {}),
            })
            return
        self._json(404, {"error": "unknown path"})

    def do_POST(self):  # noqa: N802 - http.server API
        path = self.path.split("?")[0]
        if path == "/shutdown":
            token = self.server.shutdown_token
            supplied = self.headers.get("x-dsh-ocr-shutdown-token", "")
            if not token or not hmac.compare_digest(token.encode(), supplied.encode()):
                self._json(403, {"error": "shutdown is not authorized"})
                return
            self._json(200, {"ok": True})
            self.server.shutdown()  # request thread, not the server thread
            return
        if path in ("/ocr", "/ocr-region", "/ocr-batch", "/ocr-scene"):
            engine, _, error = self.server.engine_state
            if engine is None:
                self._json(503, {"error": error or "RapidOCR is starting"})
                return
        if path == "/zoom":
            try:
                import base64
                payload = self._json_body()
                raw = str(payload.get("image") or "")
                if raw == "":
                    raise ValueError("image must be one base64 PNG/JPEG string")
                image = decode_image(base64.b64decode(raw))
                rect = payload.get("rect") or [0, 0, 1, 1]
                if not isinstance(rect, list) or len(rect) != 4:
                    raise ValueError("rect must be [x, y, w, h] as fractions of the image")
                edge = payload.get("maxEdge")
                self._png(crop_and_scale(image, rect, int(edge) if isinstance(edge, (int, float)) else 1400))
            except Exception as exc:  # noqa: BLE001 - report, never crash the server
                self._json(400, {"error": str(exc)})
            return
        if path == "/ocr-scene":
            try:
                import base64
                payload = self._json_body()
                raw = str(payload.get("image") or "")
                if raw == "":
                    raise ValueError("image must be one base64 PNG/JPEG string")
                image = decode_image(base64.b64decode(raw))
                items = payload.get("references") or []
                if not isinstance(items, list):
                    raise ValueError("references must be an array of base64 PNG/JPEG strings")
                if len(items) > 3:
                    raise ValueError("at most 3 reference frames per request")
                references = [decode_image(base64.b64decode(item)) for item in items]
                # Timed from here so `ms` covers the optional enhancement and the
                # per-region OCR the caller paid for.
                started = time.time()
                enhance = payload.get("enhance")
                if enhance:
                    # The references get the same treatment as the frame, so the
                    # frame diff still compares like with like.
                    image = enhance_image(image, enhance)
                    references = [enhance_image(reference, enhance) for reference in references]
                scene = recognize_scene(self.engine, image, references)
                ms = int((time.time() - started) * 1000)
                self._json(200, {
                    "lines": scene["lines"],
                    "regions": scene["regions"],
                    "full": scene["full"],
                    "ms": ms,
                    "w": int(image.shape[1]),
                    "h": int(image.shape[0]),
                })
            except Exception as exc:  # noqa: BLE001 - report, never crash the server
                self._json(400, {"error": str(exc)})
            return
        if path != "/ocr":
            if path == "/ocr-region":
                try:
                    import base64
                    import time as _time
                    payload = self._json_body()
                    raw = str(payload.get("image") or "")
                    if raw == "":
                        raise ValueError("image must be one base64 PNG/JPEG string")
                    started = _time.time()
                    image = decode_image(base64.b64decode(raw))
                    height, width = image.shape[0], image.shape[1]
                    rect = payload.get("rect")
                    unit = str(payload.get("unit") or "px")
                    x = y = 0
                    w, h = width, height
                    if rect is not None:
                        if not isinstance(rect, list) or len(rect) != 4:
                            raise ValueError("rect must be [x, y, w, h]")
                        if unit == "frac":
                            x, y, w, h = (float(value) * (width if index % 2 == 0 else height)
                                          for index, value in enumerate(rect))
                        else:
                            x, y, w, h = (float(value) for value in rect)
                    left = max(0, min(width - 1, int(round(x))))
                    top = max(0, min(height - 1, int(round(y))))
                    right = min(width, left + max(1, int(round(w))))
                    bottom = min(height, top + max(1, int(round(h))))
                    crop = image[top:bottom, left:right]
                    if crop.size == 0:
                        raise ValueError("the clue region is outside the image")
                    crop = enhance_image(crop, payload.get("enhance"))
                    result = self.engine(crop)
                    ms = int((_time.time() - started) * 1000)
                    self._json(200, {
                        "lines": lines_from_result(result, crop.shape[0]),
                        "ms": ms,
                        "region": {"x": left, "y": top, "w": max(1, right - left), "h": max(1, bottom - top)},
                        "w": int(width),
                        "h": int(height),
                    })
                except Exception as exc:  # noqa: BLE001 - report, never crash the server
                    self._json(400, {"error": str(exc)})
                return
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
                        labels = payload.get("labels")
                        edge = payload.get("maxEdge")
                        sheet = compose_grid(
                            images,
                            int(cols) if isinstance(cols, (int, float)) else None,
                            [str(item) if item is not None else "" for item in labels]
                            if isinstance(labels, list) else None,
                            int(edge) if isinstance(edge, (int, float)) else 1500,
                        )
                        self._png(sheet)
                        return
                    gap = payload.get("gap")
                    if payload.get("enhance"):
                        images = [enhance_image(image, payload.get("enhance")) for image in images]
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
            # Enhancement is opt-in through the query string, so the raw-body
            # call keeps working exactly as before for every existing caller.
            from urllib.parse import parse_qs, urlparse
            query = parse_qs(urlparse(self.path).query)
            enhance = {}
            if query.get("gamma"):
                try:
                    enhance["gamma"] = float(query["gamma"][0])
                except ValueError:
                    enhance["gamma"] = 1.0
            if query.get("clahe", [""])[0] in ("1", "true", "on"):
                enhance["clahe"] = True
            image = enhance_image(image, enhance)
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
    parser.add_argument("--quality", choices=("standard", "high"), default="standard")
    parser.add_argument("--instance", help="Opaque instance identifier returned by /health")
    args = parser.parse_args()

    with ThreadingHTTPServer((args.host, args.port), Handler) as server:
        server.quality = args.quality
        server.instance = args.instance
        server.shutdown_token = os.environ.get("DSH_OCR_SHUTDOWN_TOKEN")
        server.engine_state = (None, None, None)

        def initialize():
            try:
                engine, load_ms = load_engine(args.quality)
            except Exception as exc:  # noqa: BLE001 - expose startup failure through /health
                error = f"{args.quality} OCR engine load failed: {exc}"
                server.engine_state = (None, None, error)
                print(f"[ocr] {error}", file=sys.stderr, flush=True)
                return
            server.engine_state = (engine, load_ms, None)
            print(f"[ocr] rapidocr ready on http://{args.host}:{server.server_port} "
                  f"(quality {args.quality}, load {load_ms} ms)", flush=True)

        # Keep /health and image-only endpoints available while loading and
        # after failure; the host can read the error before stopping us.
        threading.Thread(target=initialize, daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        return 2 if server.engine_state[2] is not None else 0


if __name__ == "__main__":
    sys.exit(main())
