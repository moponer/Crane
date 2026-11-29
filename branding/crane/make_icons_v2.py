# -*- coding: utf-8 -*-
"""Crane 水墨飞鸟图标生成器 v2。

设计契约：
- 鸟：一笔水墨飞鸟（来自设计确认的水墨稿），展翅侧飞、笔锋飞白。
- 全尺寸统一母版：所有尺寸（含 16px 托盘）一律由同一张水墨鸟等比缩放，
  不替换成手绘剪影，保证形状/姿态与原稿一致。
- 白底 app 图标：圆角方形白底 + 居中墨鸟；同时输出透明底 mark。
- 色彩：墨 #2b3138 / 品牌蓝 #2383e2 / 纸白 #ffffff / 暖白 #f7f7f5。

输入：ink_bird_alpha.png（透明底水墨鸟，位于 generated/ 或同目录）
输出：png/ 全尺寸、icon.ico、icon.icns、tray/ 托盘模板
"""
from PIL import Image, ImageDraw, ImageFilter, ImageChops
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC_CANDIDATES = [
    os.path.join(HERE, "ink_bird_alpha.png"),
    os.path.join(HERE, "generated", "ink_bird_alpha.png"),
    r"C:\Users\Administrator\WorkBuddy\Claw\design-previews\2026-11-29-crane-logo\generated\ink_bird_alpha.png",
]
SRC = next((p for p in SRC_CANDIDATES if os.path.exists(p)), None)
if not SRC:
    raise SystemExit("找不到 ink_bird_alpha.png（透明底水墨鸟）")

INK = (43, 49, 56, 255)
BLUE = (35, 131, 226, 255)
WHITE = (255, 255, 255, 255)
PAPER = (247, 247, 245, 255)

SIZES = (1024, 512, 256, 128, 64, 48, 32, 24, 16)


def load_bird():
    """加载水墨母版：整体膨胀 2px + 躯干局部再加厚 4px，保留翅膀飞白。

    小尺寸下躯干显得纤细，故用旋转椭圆软 mask 只对躯干做额外膨胀；
    半径 ≥6 会在边缘产生白边光晕，故取 4。
    """
    im = Image.open(SRC).convert("RGBA")
    a = im.getchannel("A").filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(0.5))

    # 躯干软 mask（旋转椭圆，覆盖身体到头部）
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
    a = Image.composite(local, a, mask)
    im.putalpha(a)
    return im


def crop_tight(im, pad=0.04):
    """按 alpha 裁到鸟的紧边界，留一点余量。"""
    bb = im.getchannel("A").getbbox()
    if not bb:
        return im
    x0, y0, x1, y1 = bb
    pw = int((x1 - x0) * pad)
    ph = int((y1 - y0) * pad)
    return im.crop((max(0, x0 - pw), max(0, y0 - ph),
                    min(im.width, x1 + pw), min(im.height, y1 + ph)))


def fit(im, box):
    """等比缩放到 box 内，居中。"""
    w, h = im.size
    scale = min(box / w, box / h)
    return im.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.LANCZOS)


def mark_transparent(size, bird):
    """透明底鸟标（深浅主题通用）—— 全尺寸同一水墨母版。"""
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    art = fit(bird, int(size * 0.90))
    canvas.alpha_composite(art, ((size - art.width) // 2, (size - art.height) // 2))
    return canvas


def icon_white(size, bird):
    """白底圆角方 app 图标 —— 全尺寸同一水墨母版。"""
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(canvas)
    r = int(size * 0.235)
    d.rounded_rectangle((0, 0, size - 1, size - 1), radius=r, fill=WHITE)
    art = fit(bird, int(size * 0.78))
    canvas.alpha_composite(art, ((size - art.width) // 2, (size - art.height) // 2))
    return canvas


def main():
    bird = crop_tight(load_bird(), pad=0.03)
    out = os.path.join(HERE, "png")
    tray = os.path.join(HERE, "tray")
    os.makedirs(out, exist_ok=True)
    os.makedirs(tray, exist_ok=True)

    for s in SIZES:
        icon_white(s, bird).save(os.path.join(out, f"icon-{s}.png"))
        mark_transparent(s, bird).save(os.path.join(out, f"mark-{s}.png"))
    icon_white(1024, bird).save(os.path.join(out, "icon.png"))
    mark_transparent(1024, bird).save(os.path.join(out, "mark.png"))

    # ICO / ICNS：用 1024 白底图作为多尺寸源
    base = icon_white(1024, bird)
    base.save(os.path.join(out, "icon.ico"),
              sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    base.save(os.path.join(out, "icon.icns"))

    # 托盘模板：纯墨剪影 + alpha（16/32），以及「有更新」蓝点变体
    for s in (16, 32):
        mark_transparent(s, bird).save(os.path.join(tray, f"tray-{s}.png"))
        t = mark_transparent(s, bird).copy()
        td = ImageDraw.Draw(t)
        dot = max(3, s // 5)
        td.ellipse((s - dot - 1, 0, s - 1, dot), fill=BLUE)
        t.save(os.path.join(tray, f"tray-{s}-update.png"))

    print("written:", out, tray)


if __name__ == "__main__":
    main()
