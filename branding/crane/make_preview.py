# -*- coding: utf-8 -*-
"""Crane 交付预览图：展示全尺寸统一水墨鸟母版。"""
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import math
import os

def load_bird_heavy(path):
    """与 make_icons_v2.py 一致：整体 2px + 躯干局部 4px。"""
    im = Image.open(path).convert("RGBA")
    a = im.getchannel("A").filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(0.5))
    W, H = im.size
    mask = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(mask)
    cx, cy, rx, ry = 320, 330, 150, 85
    ang = math.radians(-18)
    pts = []
    for t in range(0, 360, 3):
        t = math.radians(t)
        x, y = rx * math.cos(t), ry * math.sin(t)
        pts.append((cx + x * math.cos(ang) - y * math.sin(ang),
                    cy + x * math.sin(ang) + y * math.cos(ang)))
    d.polygon(pts, fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(22))
    local = a.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(0.5))
    im.putalpha(Image.composite(local, a, mask))
    return im

HERE = os.path.dirname(os.path.abspath(__file__))
W, H = 1080, 900
BG = (245, 245, 245)
CARD = (255, 255, 255)
INK = (43, 49, 56)
FONT = "C:/Windows/Fonts/msyh.ttc"

def f(size):
    return ImageFont.truetype(FONT, size)

canvas = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(canvas)

def card(x, y, w, h):
    d.rounded_rectangle((x, y, x + w, y + h), radius=16, fill=CARD)

def title(x, y, text, size=15):
    d.text((x, y), text, font=f(size), fill=(110, 110, 110))

def paste_fit(img, x, y, w, h):
    im = img.convert("RGBA")
    s = min(w / im.width, h / im.height)
    im = im.resize((max(1, int(im.width * s)), max(1, int(im.height * s))), Image.LANCZOS)
    canvas.paste(im, (int(x + (w - im.width) / 2), int(y + (h - im.height) / 2)), im)

d.text((36, 22), "Crane — 水墨飞鸟 · 一整套（无蓝块 / 笔触加厚 / 全尺寸统一母版）",
       font=f(27), fill=(32, 32, 32))

# Row 1
cw, gap = 328, 16
xs = [36, 36 + cw + gap, 36 + 2 * (cw + gap)]
for x in xs:
    card(x, 76, cw, 292)
title(xs[0] + 18, 92, "01 水墨主视觉")
paste_fit(load_bird_heavy(os.path.join(HERE, "ink_bird_alpha.png")), xs[0] + 24, 118, cw - 48, 232)
title(xs[1] + 18, 92, "02 白底 app 图标（无蓝块）")
paste_fit(Image.open(os.path.join(HERE, "png", "icon-512.png")), xs[1] + 24, 118, cw - 48, 232)
title(xs[2] + 18, 92, "03 深浅双主题")
paste_fit(Image.open(os.path.join(HERE, "png", "mark-128.png")), xs[2] + 20, 150, 124, 124)
dark = Image.new("RGBA", (150, 260), (28, 28, 30, 255))
mk = Image.open(os.path.join(HERE, "png", "mark-128.png")).convert("RGBA")
tint = Image.new("RGBA", mk.size, (120, 132, 148, 255))
tint.putalpha(mk.getchannel("A"))
dark.alpha_composite(tint, ((150 - tint.width) // 2, (260 - tint.height) // 2))
canvas.paste(dark, (xs[2] + 158, 98), dark)

# Row 2 - size ladder
card(36, 384, 1008, 256)
title(54, 400, "04 尺寸阶梯（16 / 24 / 32 / 48 / 64 / 128 — 全部由同一水墨鸟缩放，不换形状）")
sizes = [16, 24, 32, 48, 64, 128]
x = 76
baseline = 596
for s in sizes:
    im = Image.open(os.path.join(HERE, "png", f"icon-{s}.png")).convert("RGBA")
    canvas.paste(im, (x, baseline - s), im)
    d.text((x + max(0, (s - 16) // 2), baseline + 10), str(s), font=f(13), fill=(120, 120, 120))
    x += max(s, 40) + 108

# Row 3
card(36, 656, 660, 224)
title(54, 672, "05 托盘模板（水墨鸟 · 含更新角标）")
x = 66
for name in ("tray-16.png", "tray-16-update.png", "tray-32.png", "tray-32-update.png"):
    im = Image.open(os.path.join(HERE, "tray", name)).convert("RGBA")
    im = im.resize((im.width * 3, im.height * 3), Image.LANCZOS)
    bg = Image.new("RGBA", im.size, (255, 255, 255, 255))
    bg.alpha_composite(im)
    canvas.paste(bg.convert("RGB"), (x, 724))
    x += im.width + 28

card(712, 656, 332, 224)
title(730, 672, "06 交付清单")
lines = [
    "· crane-mark-v2.svg / icon-v2.svg",
    "· ink_bird_alpha.png 水墨母版",
    "· png/ 全尺寸 icon + mark",
    "· icon.ico / icon.icns",
    "· tray/ 16·32 + 更新角标",
    "· 笔触加厚 2px，保留水墨飞白",
]
for i, line in enumerate(lines):
    d.text((730, 694 + i * 22), line, font=f(14), fill=(75, 75, 75))

out = os.path.join(HERE, "DELIVERY-PREVIEW.png")
canvas.save(out)
print(out)
