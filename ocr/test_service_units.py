"""Unit checks for the batch / sheet helpers, without loading the OCR engine.

Run with the plugin's own venv because cv2/numpy live there:

    ocr\\venv\\Scripts\\python.exe ocr\\test_service_units.py
"""

import sys

import numpy as np

import service


def make_image(height, width, value):
    return np.full((height, width, 3), value, dtype=np.uint8)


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


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("SERVICE UNITS OK")
    sys.exit(0)
