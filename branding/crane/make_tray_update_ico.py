# -*- coding: utf-8 -*-
"""Generate a Windows tray icon with a white rounded background plus an
update badge (blue dot). Mirrors branding/crane/make_icons_v2.py's look so the
tray icon stays legible on both light and dark taskbars.
"""
from PIL import Image, ImageDraw
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "png", "icon-1024.png")
OUT = os.path.join(HERE, "..", "..", "apps", "desktop", "src", "images", "icon-update.ico")

BLUE = (35, 131, 226, 255)


def with_badge(size: int) -> Image.Image:
    base = Image.open(SRC).convert("RGBA").resize((size, size), Image.LANCZOS)
    draw = ImageDraw.Draw(base)
    dot = max(5, int(size * 0.34))
    margin = max(1, int(size * 0.04))
    x1 = size - margin
    y1 = margin
    draw.ellipse((x1 - dot, y1, x1, y1 + dot), fill=(255, 255, 255, 255))
    inset = max(1, int(dot * 0.18))
    draw.ellipse((x1 - dot + inset, y1 + inset, x1 - inset, y1 + dot - inset), fill=BLUE)
    return base


def main() -> None:
    frames = [with_badge(s) for s in (16, 24, 32, 48, 64, 128, 256)]
    frames[-1].save(
        OUT,
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print("written:", OUT)


if __name__ == "__main__":
    main()
