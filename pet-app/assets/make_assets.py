# Regenerates the built-in transparent placeholder sprite and tray icon.
# Usage: python make_assets.py   (Pillow required)
from PIL import Image, ImageChops, ImageDraw, ImageFilter

import os

S = 4
BASE = 512
W = BASE * S
OUT_DIR = os.path.dirname(os.path.abspath(__file__))


def p(v):
    return int(round(v * S))


def poly(draw, points, fill, outline, width):
    pts = [(p(x), p(y)) for x, y in points]
    draw.polygon(pts, fill=fill)
    draw.line(pts + [pts[0]], fill=outline, width=width, joint="curve")


def clipped_shade(base_image, mask, color, blur):
    layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    ImageDraw.Draw(layer).ellipse(color[0], fill=color[1])
    layer = layer.filter(ImageFilter.GaussianBlur(p(blur)))
    alpha = ImageChops.multiply(layer.getchannel("A"), mask)
    layer.putalpha(alpha)
    return Image.alpha_composite(base_image, layer)


def build_sprite():
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    stroke = p(5)
    deep = (204, 96, 12, 255)
    orange = (255, 156, 56, 255)
    orange_dark = (246, 126, 28, 255)
    cream = (255, 238, 208, 255)

    body = (p(58), p(128), p(400), p(382))

    # Tail (right side, behind the body)
    poly(d, [(368, 214), (496, 138), (464, 256), (498, 374), (362, 300)],
         orange_dark, deep, stroke)

    # Top and bottom fins
    poly(d, [(178, 158), (234, 66), (300, 142)], orange_dark, deep, stroke)
    poly(d, [(180, 356), (236, 446), (298, 368)], orange_dark, deep, stroke)

    # Body
    d.ellipse(body, fill=orange, outline=deep, width=stroke)

    # Body mask for clipped shading
    mask = Image.new("L", (W, W), 0)
    ImageDraw.Draw(mask).ellipse(body, fill=255)

    # Warm shade on the lower half, highlights on top left
    img = clipped_shade(img, mask, ((p(70), p(270), p(392), p(410)), (198, 78, 6, 80)), 26)
    img = clipped_shade(img, mask, ((p(84), p(136), p(300), p(226)), (255, 255, 255, 70)), 22)
    d = ImageDraw.Draw(img)

    # Belly
    d.ellipse((p(112), p(250), p(330), p(372)), fill=cream)

    # Bubbles
    for cx, cy, r in ((432, 152, 17), (464, 110, 11), (404, 100, 7)):
        d.ellipse((p(cx - r), p(cy - r), p(cx + r), p(cy + r)),
                  fill=(255, 255, 255, 70), outline=(255, 255, 255, 150), width=p(3))

    # Eyes
    for cx, cy, r in ((148, 224, 44), (236, 212, 37)):
        d.ellipse((p(cx - r), p(cy - r), p(cx + r), p(cy + r)),
                  fill=(255, 255, 255, 255), outline=(120, 62, 12, 255), width=p(4))
        pr = int(r * 0.52)
        d.ellipse((p(cx - pr + 2), p(cy - pr + 3), p(cx + pr + 2), p(cy + pr + 3)),
                  fill=(44, 37, 34, 255))
        gr = max(4, int(r * 0.2))
        d.ellipse((p(cx - gr - 4), p(cy - gr - 4), p(cx + gr - 4), p(cy + gr - 4)),
                  fill=(255, 255, 255, 240))

    # Blush
    blush = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    bd = ImageDraw.Draw(blush)
    bd.ellipse((p(80), p(276), p(140), p(312)), fill=(255, 124, 140, 125))
    bd.ellipse((p(248), p(268), p(302), p(302)), fill=(255, 124, 140, 125))
    blush = blush.filter(ImageFilter.GaussianBlur(p(7)))
    img = Image.alpha_composite(img, blush)
    d = ImageDraw.Draw(img)

    # Smile
    d.arc((p(154), p(288), p(226), p(342)), start=18, end=162,
          fill=(120, 62, 12, 255), width=p(6))

    small = img.resize((BASE, BASE), Image.LANCZOS)
    return small


def main():
    sprite = build_sprite()
    png_path = os.path.join(OUT_DIR, "builtin_pet.png")
    sprite.save(png_path, "PNG", optimize=True)
    print("wrote", png_path)

    icon_base = sprite.resize((256, 256), Image.LANCZOS)
    ico_path = os.path.join(OUT_DIR, "pet.ico")
    icon_base.save(ico_path, format="ICO",
                   sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("wrote", ico_path)


if __name__ == "__main__":
    main()
