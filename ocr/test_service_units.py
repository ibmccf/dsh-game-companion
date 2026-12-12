"""Unit checks for the OCR sidecar, without loading the real OCR models.

Covers the pure geometry helpers (video-moment stacking, contact sheets), the
changed-region scene path and the /ocr-scene route. The engine is always a fake
callable that returns fixed boxes, so RapidOCR is never imported; the route
tests bind an ephemeral 127.0.0.1 port and shut it down again, so nothing leaves
the machine.

Run with the plugin's own venv because cv2/numpy live there:

    ocr\\venv\\Scripts\\python.exe ocr\\test_service_units.py
"""

import base64
import json
import sys
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import cv2
import numpy as np

import service


def make_image(height, width, value):
    return np.full((height, width, 3), value, dtype=np.uint8)


def encode_png(image):
    ok, buffer = cv2.imencode(".png", image)
    assert ok, "could not encode the test frame"
    return base64.b64encode(buffer.tobytes()).decode("ascii")


def assert_close(actual, expected, tolerance=0.002):
    assert len(actual) == len(expected), (actual, expected)
    for got, want in zip(actual, expected):
        assert abs(got - want) <= tolerance, (actual, expected)


class FakeResult:
    """The shape RapidOCR returns: parallel texts, scores and 4-point boxes."""

    def __init__(self, txts, scores, boxes):
        self.txts = txts
        self.scores = scores
        self.boxes = boxes


class FakeEngine:
    """Callable engine stand-in: one fixed line, no models, no network."""

    def __init__(self, text="TEST", score=0.9):
        self.text = text
        self.score = score
        self.calls = 0
        self.crops = []

    def __call__(self, image):
        height, width = image.shape[:2]
        self.calls += 1
        self.crops.append(np.array(image, copy=True))
        x1, y1 = 4, 4
        x2, y2 = max(x1 + 1, width // 2), max(y1 + 1, height // 2)
        box = np.array([[[x1, y1], [x2, y1], [x2, y2], [x1, y2]]], dtype=np.float32)
        return FakeResult([self.text], [self.score], box)


def start_server(engine, error=None):
    """A real HTTP server over a fake engine_state, on an ephemeral port."""
    server = ThreadingHTTPServer(("127.0.0.1", 0), service.Handler)
    server.quality = "standard"
    server.instance = "unit-test"
    server.shutdown_token = None
    server.engine_state = (engine, 0, error)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


def stop_server(server, thread):
    server.shutdown()
    server.server_close()
    thread.join(timeout=5)


def post_json(port, path, payload):
    request = urllib.request.Request(
        "http://127.0.0.1:%d%s" % (port, path),
        data=json.dumps(payload).encode("utf-8"),
        headers={"content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


def test_stack_offsets():
    images = [make_image(100, 200, 10), make_image(80, 200, 20), make_image(120, 200, 30)]
    stack, offsets = service.stack_bands(images, gap=24)
    assert offsets == [0, 124, 228], offsets
    assert stack.shape == (348, 200, 3), stack.shape
    # Each band must land exactly at its offset, and the gap must be black.
    assert int(stack[0, 0, 0]) == 10
    assert int(stack[124, 0, 0]) == 20
    assert int(stack[228, 0, 0]) == 30
    assert int(stack[110, 0, 0]) == 0
    print("stack offsets OK")


def test_stack_resizes_width():
    images = [make_image(50, 200, 1), make_image(50, 100, 2)]
    stack, _ = service.stack_bands(images, gap=10)
    assert stack.shape[1] == 200, stack.shape
    print("width normalisation OK")


def test_grid_layout():
    images = [make_image(90, 160, i * 10) for i in range(6)]
    sheet = service.compose_grid(images)
    assert sheet.shape[0] == 180 and sheet.shape[1] == 480, sheet.shape  # 2 rows x 3 cols
    assert int(sheet[0, 0, 0]) == 0
    assert int(sheet[0, 160, 0]) == 200  # vertical seam at the cell boundary
    assert int(sheet[0, 161, 0]) == 10
    print("grid layout OK")


def test_grid_single():
    image = make_image(10, 10, 7)
    assert service.compose_grid([image]).shape == (10, 10, 3)
    print("single-image sheet OK")


def test_raw_lines_pixel_box():
    boxes = np.array([[[10, 10], [110, 10], [110, 40], [10, 40]]], dtype=np.float32)
    lines = service.raw_lines(FakeResult(["A"], [0.5], boxes))
    assert len(lines) == 1, lines
    item = lines[0]
    assert item["text"] == "A" and item["score"] == 0.5
    # Pixel box from the four corner points, centre derived from it.
    assert item["centre"] == 25.0, item
    assert item["box"] == [10.0, 10.0, 110.0, 40.0], item
    # No boxes at all: optional box is None and the old fields are unchanged.
    assert service.raw_lines(FakeResult(["B"], [0.4], None)) == [
        {"text": "B", "centre": None, "score": 0.4, "box": None}]
    print("raw_lines pixel box OK")


def test_lines_from_result_output_unchanged():
    boxes = np.array([[[10, 10], [110, 10], [110, 40], [10, 40]]], dtype=np.float32)
    assert service.lines_from_result(FakeResult(["A"], [0.5], boxes), 200) == [
        {"text": "A", "y": 0.125, "score": 0.5}]
    print("lines_from_result output unchanged OK")


def test_scene_regions_local_change():
    image = make_image(300, 400, 0)
    reference = image.copy()
    image[120:160, 150:210] = 255
    regions, full = service.scene_regions(image, [reference])
    assert full is False, "a single changed block must not read the whole frame"
    assert len(regions) == 1, regions
    left, top, right, bottom = regions[0]
    # The padded crop has to cover the whole changed block.
    assert left <= 150 and top <= 120, regions
    assert right >= 210 and bottom >= 160, regions
    print("scene local region OK")


def test_scene_regions_full_frame_fallbacks():
    image = make_image(300, 400, 0)
    assert service.scene_regions(image, []) == ([(0, 0, 400, 300)], True)
    # A reference of another size cannot be diffed: read the whole frame.
    regions, full = service.scene_regions(image, [make_image(200, 300, 0)])
    assert full is True and regions == [(0, 0, 400, 300)], (regions, full)
    print("scene full-frame fallbacks OK")


def test_scene_regions_many_blocks():
    image = make_image(800, 1000, 0)
    reference = image.copy()
    for x, y in ((100, 100), (400, 100), (700, 100), (100, 400), (400, 400), (700, 400)):
        image[y:y + 20, x:x + 30] = 255
    regions, full = service.scene_regions(image, [reference])
    assert full is True, "more than four changed regions must read the whole frame"
    assert regions == [(0, 0, 1000, 800)], regions
    print("scene many-blocks fallback OK")


def test_scene_regions_large_change():
    image = make_image(300, 400, 0)
    reference = image.copy()
    image[:, :200] = 255  # half the frame changes
    regions, full = service.scene_regions(image, [reference])
    assert full is True, "half-frame changes must read the whole frame"
    assert regions == [(0, 0, 400, 300)], regions
    print("scene large-area fallback OK")


def test_recognize_scene_single_region():
    image = make_image(300, 400, 0)
    reference = image.copy()
    image[120:160, 150:210] = 255
    regions, full = service.scene_regions(image, [reference])
    assert full is False and len(regions) == 1, (regions, full)
    left, top, right, bottom = regions[0]
    engine = FakeEngine()
    scene = service.recognize_scene(engine, image, [reference])
    assert scene["full"] is False, scene
    expected_region = [round(left / 400, 4), round(top / 300, 4),
                       round((right - left) / 400, 4), round((bottom - top) / 300, 4)]
    assert scene["regions"] == [expected_region], (scene["regions"], expected_region)
    assert engine.calls == 1 and len(scene["lines"]) == 1, (engine.calls, scene["lines"])
    line = scene["lines"][0]
    assert line["text"] == "TEST" and abs(line["score"] - 0.9) < 1e-9, line
    # The engine saw exactly the padded crop, cut from the untouched original.
    assert len(engine.crops) == 1 and engine.crops[0].shape == (bottom - top, right - left, 3)
    assert np.array_equal(engine.crops[0], image[top:bottom, left:right])
    # Crop-local box 4,4 .. w//2,h//2 mapped back to whole-image fractions.
    crop_height, crop_width = engine.crops[0].shape[:2]
    expected_box = [(left + 4) / 400, (top + 4) / 300,
                    (left + crop_width // 2) / 400, (top + crop_height // 2) / 300]
    assert_close(line["box"], expected_box)
    assert 0.0 <= line["box"][0] <= line["box"][2] <= 1.0, line
    assert 0.0 <= line["box"][1] <= line["box"][3] <= 1.0, line
    # y follows the same convention as /ocr: vertical centre of the box.
    assert abs(line["y"] - (expected_box[1] + expected_box[3]) / 2) <= 0.002, line
    print("scene single-region OCR OK")


def test_recognize_scene_multiple_regions():
    image = make_image(300, 1000, 0)
    reference = image.copy()
    for x0, y0, x1, y1 in ((100, 100, 130, 120), (800, 100, 830, 120)):
        image[y0:y1, x0:x1] = 255
    regions, full = service.scene_regions(image, [reference])
    assert full is False and len(regions) == 2, (regions, full)
    engine = FakeEngine()
    scene = service.recognize_scene(engine, image, [reference])
    assert scene["full"] is False and len(scene["regions"]) == 2, scene
    expected_regions = [[round(left / 1000, 4), round(top / 300, 4),
                         round((right - left) / 1000, 4), round((bottom - top) / 300, 4)]
                        for left, top, right, bottom in regions]
    assert scene["regions"] == expected_regions, (scene["regions"], expected_regions)
    # Two disjoint regions, two engine calls, two lines merged into one list.
    assert engine.calls == 2 and len(scene["lines"]) == 2, (engine.calls, scene["lines"])
    assert sorted(crop.shape[:2] for crop in engine.crops) == sorted(
        (bottom - top, right - left) for left, top, right, bottom in regions)
    expected_boxes = []
    for left, top, right, bottom in regions:
        crop_width, crop_height = right - left, bottom - top
        expected_boxes.append([(left + 4) / 1000, (top + 4) / 300,
                               (left + crop_width // 2) / 1000,
                               (top + crop_height // 2) / 300])
    for got, want in zip(sorted(line["box"] for line in scene["lines"]), sorted(expected_boxes)):
        assert_close(got, want)
    # Each mapped box centre lies inside one of the reported regions.
    for line in scene["lines"]:
        x1, y1, x2, y2 = line["box"]
        centre_x, centre_y = (x1 + x2) / 2, (y1 + y2) / 2
        assert any(rx <= centre_x <= rx + rw and ry <= centre_y <= ry + rh
                   for rx, ry, rw, rh in scene["regions"]), (line, scene["regions"])
    print("scene multi-region OCR OK")


def test_recognize_scene_full_frame():
    image = make_image(100, 160, 0)
    engine = FakeEngine()
    scene = service.recognize_scene(engine, image, [])
    assert scene["full"] is True, scene
    assert scene["regions"] == [[0.0, 0.0, 1.0, 1.0]], scene["regions"]
    assert engine.calls == 1 and engine.crops[0].shape == (100, 160, 3)
    line = scene["lines"][0]
    assert line["text"] == "TEST" and line["box"] is not None and line["y"] is not None
    assert_close(line["box"], [4 / 160, 4 / 100, 80 / 160, 50 / 100])
    # A mismatched reference falls back to the same single whole-frame read.
    engine = FakeEngine()
    scene = service.recognize_scene(engine, image, [make_image(50, 80, 0)])
    assert scene["full"] is True and scene["regions"] == [[0.0, 0.0, 1.0, 1.0]], scene
    assert engine.calls == 1 and engine.crops[0].shape == (100, 160, 3)
    print("scene whole-frame OCR OK")


def test_ocr_scene_endpoint():
    # Whole-frame fallback (no references) with enhancement enabled.
    image = make_image(100, 160, 70)
    image[60:80, 40:80] = 200
    encoded = encode_png(image)
    engine = FakeEngine()
    server, thread = start_server(engine)
    try:
        port = server.server_port
        status, payload = post_json(port, "/ocr-scene", {
            "image": encoded,
            "enhance": {"gamma": 1.6, "clahe": True},
        })
        assert status == 200, (status, payload)
        assert payload["full"] is True, payload
        assert payload["regions"] == [[0.0, 0.0, 1.0, 1.0]], payload["regions"]
        assert payload["w"] == 160 and payload["h"] == 100, (payload["w"], payload["h"])
        # Enhancement is real work, but the whole scene call must stay far under
        # the plugin's 90 s OCR budget.
        assert isinstance(payload["ms"], int) and 0 <= payload["ms"] < 90000, payload["ms"]
        assert len(payload["lines"]) == 1 and engine.calls == 1, payload["lines"]
        line = payload["lines"][0]
        assert line["text"] == "TEST" and line["box"] is not None and line["y"] is not None, line
        # Enhancement really happened before the engine saw the frame.
        assert engine.crops[0].shape == (100, 160, 3)
        assert not np.array_equal(engine.crops[0], image)

        # One changed block versus a same-size reference: only that region is read.
        image = make_image(480, 640, 0)
        reference = image.copy()
        image[200:260, 280:360] = 255
        status, payload = post_json(port, "/ocr-scene", {
            "image": encode_png(image),
            "references": [encode_png(reference)],
        })
        assert status == 200, (status, payload)
        assert payload["full"] is False, payload
        assert len(payload["regions"]) == 1, payload["regions"]
        assert len(payload["lines"]) == 1, payload["lines"]
        assert payload["lines"][0]["box"] is not None
        region = payload["regions"][0]
        assert region[0] < 280 / 640 and region[1] < 200 / 480, region
        assert region[0] + region[2] > 360 / 640 and region[1] + region[3] > 260 / 480, region

        # Bad input is a reported 400, never a dropped connection.
        status, payload = post_json(port, "/ocr-scene", {"image": encoded, "references": [encoded] * 4})
        assert status == 400, (status, payload)
        status, payload = post_json(port, "/ocr-scene", {"image": "!!! not an image !!!"})
        assert status == 400, (status, payload)
        status, payload = post_json(port, "/ocr-scene", {"references": [encoded]})
        assert status == 400, (status, payload)
    finally:
        stop_server(server, thread)
    print("/ocr-scene route OK")


def test_ocr_scene_engine_not_ready():
    server, thread = start_server(None, error="RapidOCR is starting")
    try:
        status, payload = post_json(server.server_port, "/ocr-scene", {"image": "x"})
        assert status == 503, (status, payload)
        assert "starting" in payload["error"], payload
    finally:
        stop_server(server, thread)
    print("/ocr-scene 503 OK")


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("SERVICE UNITS OK")
    sys.exit(0)
