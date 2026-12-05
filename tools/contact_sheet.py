#!/usr/bin/env python
"""Render the contact sheet for a debrief folder.

Reads frames.json (produced by debrief.mjs), lays the frames out 6 per row at
300x180 thumbnails and stamps "NN HH:MM:SS" under each one.

Usage:
    python contact_sheet.py --frames-dir <dir> --manifest <frames.json> --out <png>
                            [--cols 6] [--cell 300x180]
"""
import argparse
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFont

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


def load_font(size=13):
    for path in FONT_CANDIDATES:
        try:
            if os.path.exists(path):
                return ImageFont.truetype(path, size)
        except Exception:
            continue
    try:
        return ImageFont.load_default()
    except Exception:
        return None


def parse_cell(text):
    try:
        w, h = text.lower().split("x")
        return max(40, int(w)), max(30, int(h))
    except Exception:
        return 300, 180


def main(argv=None):
    ap = argparse.ArgumentParser(description="Build a contact sheet from frames.json")
    ap.add_argument("--frames-dir", required=True)
    ap.add_argument("--manifest", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--cols", type=int, default=6)
    ap.add_argument("--cell", default="300x180")
    args = ap.parse_args(argv)

    with open(args.manifest, "r", encoding="utf-8") as fh:
        manifest = json.load(fh)

    cell_w, cell_h = parse_cell(args.cell)
    label_h = 20
    cols = max(1, args.cols)
    rows = (len(manifest) + cols - 1) // cols if manifest else 1

    sheet = Image.new("RGB", (cols * cell_w, rows * (cell_h + label_h)), (18, 20, 26))
    draw = ImageDraw.Draw(sheet)
    font = load_font(13)

    placed = 0
    for index, entry in enumerate(manifest):
        name = os.path.basename(entry.get("file") or "")
        path = os.path.join(args.frames_dir, name)
        if not name or not os.path.exists(path):
            continue
        try:
            image = Image.open(path).convert("RGB")
        except Exception:
            continue
        image.thumbnail((cell_w - 4, cell_h - 4))
        x = (index % cols) * cell_w
        y = (index // cols) * (cell_h + label_h)
        sheet.paste(image, (x + (cell_w - image.width) // 2, y + (cell_h - image.height) // 2))
        label = "{}  {}".format(entry.get("n", ""), entry.get("localTime", "")).strip()
        if font is not None:
            draw.text((x + 6, y + cell_h + 2), label, fill=(170, 178, 194), font=font)
        placed += 1

    if placed == 0:
        print("contact_sheet: no frames could be read", file=sys.stderr)
        return 1

    out_dir = os.path.dirname(os.path.abspath(args.out))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    sheet.save(args.out, optimize=True)
    print("contact_sheet: {} frames -> {} ({}x{})".format(placed, args.out, sheet.width, sheet.height))
    return 0


if __name__ == "__main__":
    sys.exit(main())
