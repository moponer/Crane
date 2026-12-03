# -*- coding: utf-8 -*-
"""真·煽翅：只动翅膀，身体静止，逐帧形变渲染。

- 身体：完全静止（不动、不俯仰、不呼吸）
- 双翼：翼根带 35% 基础摆幅（不锁死），翼尖 100% 摆幅，中间平滑
- 尾巴：静止
- 相位错开，左右翼幅度略不同，更自然

每帧从母版 warp 出完整鸟，无切割、无重影。
"""
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "ink_bird_alpha.png")
OUT = os.path.join(HERE, "frames")
os.makedirs(OUT, exist_ok=True)

_src = np.array(Image.open(SRC).convert("RGBA"))
PAD = 40  # 扩边，给身体浮动/翅膀摆动留余量，避免边缘裁切
src = np.zeros((_src.shape[0] + PAD * 2, _src.shape[1] + PAD * 2, 4), dtype=np.uint8)
src[PAD:PAD + _src.shape[0], PAD:PAD + _src.shape[1]] = _src
H, W = src.shape[:2]
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)

# 坐标加 PAD 偏移
BODY_C = (320.0 + PAD, 340.0 + PAD)     # 身体中心
ROOT_L = (250.0 + PAD, 300.0 + PAD)     # 左翼根
ROOT_R = (340.0 + PAD, 290.0 + PAD)     # 右翼根
ROOT_T = (200.0 + PAD, 410.0 + PAD)     # 尾根


def feather_mask(poly, blur):
    m = Image.new("L", (W, H), 0)
    ImageDraw.Draw(m).polygon(poly, fill=255)
    return np.asarray(m.filter(ImageFilter.GaussianBlur(blur)), dtype=np.float32) / 255.0


ML = feather_mask([(30, 40), (300, 90), (310, 320), (210, 340), (40, 200)], 30)
MR = feather_mask([(265, 20), (370, 30), (360, 310), (280, 300)], 28)
MT = feather_mask([(90, 375), (270, 380), (290, 500), (110, 495)], 26)


def ramp(root, r0, r1):
    d = np.hypot(xx - root[0], yy - root[1])
    t = np.clip((d - r0) / (r1 - r0), 0, 1)
    return t * t * (3 - 2 * t)


RL = ramp(ROOT_L, 0, 200)   # 翼根处也有 35% 基础摆幅
RR = ramp(ROOT_R, 0, 180)
RT = ramp(ROOT_T, 0, 140)


def warp(phase):
    """只动翅膀：身体/尾巴完全静止，phase 为 0..2π 的周期相位。"""
    # 身体全局变换全部关闭 —— 身体保持静止
    sx, sy = xx, yy

    # --- 仅翅膀局部逆旋转（在源图坐标系里绕各自根部）---
    # 左翼：翼根基础摆幅 35%，翼尖 100%
    aL = math.radians(18.0 * math.sin(phase)) * (0.35 + 0.65 * RL) * ML
    # 右翼：幅度略小、相位略错开，更自然
    aR = math.radians(-15.0 * math.sin(phase + 0.18)) * (0.35 + 0.65 * RR) * MR
    # 尾巴：静止，不动
    aT = np.zeros_like(aL)

    dxl, dyl = sx - ROOT_L[0], sy - ROOT_L[1]
    sx_l = ROOT_L[0] + dxl * np.cos(aL) + dyl * np.sin(aL)
    sy_l = ROOT_L[1] - dxl * np.sin(aL) + dyl * np.cos(aL)

    dxr, dyr = sx - ROOT_R[0], sy - ROOT_R[1]
    sx_r = ROOT_R[0] + dxr * np.cos(aR) + dyr * np.sin(aR)
    sy_r = ROOT_R[1] - dxr * np.sin(aR) + dyr * np.cos(aR)

    dxt, dyt = sx - ROOT_T[0], sy - ROOT_T[1]
    sx_t = ROOT_T[0] + dxt * np.cos(aT) + dyt * np.sin(aT)
    sy_t = ROOT_T[1] - dxt * np.sin(aT) + dyt * np.cos(aT)

    # 区域权重：互斥，重叠处取最大
    wmax = np.maximum.reduce([ML, MR, MT])
    ws = np.maximum(ML + MR + MT, 1e-6)
    base = np.clip(1 - wmax, 0, 1)
    sx_out = (base * sx + ML * sx_l + MR * sx_r + MT * sx_t) / (base + ws)
    sy_out = (base * sy + ML * sy_l + MR * sy_r + MT * sy_t) / (base + ws)

    return cv2.remap(src, sx_out.astype(np.float32), sy_out.astype(np.float32),
                     cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT,
                     borderValue=(0, 0, 0, 0))


def build_all():
    N = 16
    frames = []
    for i in range(N):
        arr = warp(2 * math.pi * i / N)
        im = Image.fromarray(arr)
        im.save(os.path.join(OUT, f"flap-{i:02d}.png"))
        frames.append(im)

    # 对比图
    picks = [(None, "original"), (2, "phase 45°"), (4, "90°"), (8, "180°"), (12, "270°")]
    cell = 320
    strip = Image.new("RGB", (cell * len(picks) + 40, cell + 60), (247, 247, 245))
    d = ImageDraw.Draw(strip)
    font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 16)
    for j, (idx, label) in enumerate(picks):
        im = src if idx is None else np.array(frames[idx])  # src 已含 PAD，尺寸一致
        bg = Image.new("RGBA", (W, H), (255, 255, 255, 255))
        bg.alpha_composite(Image.fromarray(im))
        bg = bg.convert("RGB").resize((cell - 20, cell - 20), Image.LANCZOS)
        x = 20 + j * cell
        strip.paste(bg, (x, 16))
        d.text((x + 6, cell + 20), label, font=font, fill=(60, 60, 60))
    strip.save(os.path.join(HERE, "flap-preview.png"))

    # 精灵图：16 帧 × 128px
    S = 128
    sheet = Image.new("RGBA", (S * N, S), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        sheet.alpha_composite(f.resize((S, S), Image.LANCZOS), (i * S, 0))
    sheet.save(os.path.join(HERE, "crane-flap-sprite.png"), optimize=True)

    # APNG（三档尺寸）
    for size in (550, 256, 128):
        name = "crane-flap-real.apng" if size == 550 else f"crane-flap-real-{size}.apng"
        fs = [f if size == 550 else f.resize((size, size), Image.LANCZOS) for f in frames]
        fs[0].save(os.path.join(HERE, name), save_all=True, append_images=fs[1:],
                   duration=75, loop=0, disposal=2, optimize=True)

    # GIF（白底）
    gif = []
    for f in frames:
        bg = Image.new("RGBA", f.size, (255, 255, 255, 255))
        bg.alpha_composite(f)
        gif.append(bg.convert("RGB").resize((360, 360), Image.LANCZOS))
    gif[0].save(os.path.join(HERE, "crane-flap-real.gif"), save_all=True,
                append_images=gif[1:], duration=75, loop=0, optimize=True)

    print(f"built {N} frames + sprite/apng/gif -> {HERE}")


if __name__ == "__main__":
    build_all()
