#!/usr/bin/env sh
# Crane 图标从 next/branding/crane/ 同步到本目录（手工复制，不自动生成）。
#
# 生成全部尺寸：
#   python next/branding/crane/make_icons_v2.py   # 需 ink_bird_alpha.png
# 生成交付预览：
#   python next/branding/crane/make_preview.py    # → DELIVERY-PREVIEW.png
#
# 同步映射（branding/crane → 本目录）：
#   png/icon.png        → icon.png
#   png/icon-512.png    → icon-512.png 与 icon@2x.png
#   png/icon.ico/.icns  → icon.ico / icon.icns
#   crane-icon-v2.svg   → icon.svg
#   crane-mark-v2.svg   → glyph.svg（同时复制为 public/boot.svg）
#   tray/tray-16*.png   → iconTemplate*.png
#   tray/tray-32*.png   → iconTemplate@2x*.png
echo "see next/branding/crane/make_icons_v2.py; copy png/* + crane-*.svg into src/images and public/" >&2
exit 1
