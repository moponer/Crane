# Crane 煽翅动画

**身体完全静止，只有翅膀在扇。形变逐帧版，不是把静态 SVG 切三块旋转的取巧方案。**

每一帧都是从 `ink_bird_alpha.png` 母版形变出的完整鸟：
- 身体、尾巴：完全静止（不动、不俯仰、不呼吸）
- 双翼：翼根保留 35% 基础摆幅（不锁死），翼尖 100% 摆幅，中间 smoothstep 过渡
- 左右翼相位错开、幅度略不同，更自然
- 没有飞入动画

没有 clipPath 切割、没有重影、没有断口。

## 交付清单

| 文件 | 用途 |
|---|---|
| `preview-real.html` | 演示页，两种播放方式并排对比 |
| `crane-flap-sprite.png` | 16 帧精灵图（2048×128），CSS `steps()` 播放，推荐 |
| `crane-flap-real.apng` | 透明底 APNG，550px |
| `crane-flap-real-256.apng` | 透明底 APNG，256px |
| `crane-flap-real-128.apng` | 透明底 APNG，128px |
| `crane-flap-real.gif` | 白底 GIF，360px（兼容老浏览器） |
| `frames/flap-00..15.png` | 16 张逐帧 PNG |
| `CraneAnimated.tsx` | React 组件，仅煽翅 |
| `make_flap_frames.py` | 帧生成器（改角度后重跑） |
| `flap-preview.png` | 帧对比图（original / 45° / 90° / 180° / 270°） |

## 用法

**CSS 精灵图（最轻、兼容性最好）**：

```html
<div style="
  width:40px; height:40px;
  background:url(crane-flap-sprite.png) 0 0 / 2048px 128px no-repeat;
  animation: flap 1.2s steps(16) infinite;
"></div>
<style>
@keyframes flap { from { background-position:0 0; } to { background-position:-1920px 0; } }
</style>
```

**APNG / GIF**：`<img src="crane-flap-real-256.apng" width="40">`，浏览器自动播。

**React 组件**：

```tsx
import { CraneAnimated } from './CraneAnimated';

<CraneAnimated size={28} />
<CraneAnimated size={40} flapDuration={0.9} />
```

Props：`size`（默认 28）、`flapDuration`（默认 1.2s）、`spriteUrl`（精灵图路径，默认 `./crane-flap-sprite.png`）、`className`。

> 精灵图颜色固定为母版墨色 `#2b3138`。若要深色主题下的煽翅帧，改 `make_flap_frames.py` 里母版颜色后重生成。

## 可调参数

| 参数 | 位置 | 默认 |
|---|---|---|
| 翼尖摆角 | `warp()` 的 `aL / aR` | 左 18° / 右 15° |
| 翼根基础摆幅 | `aL/aR` 的 `0.35` 系数 | 35% |
| 翅膀相位差 | `aR` 的 `phase + 0.18` | 0.18 rad |
| 帧间隔 | `@keyframes flapSteps` 时长 | 1.2s ÷ 16 = 75ms/帧 |

改完参数跑 `python make_flap_frames.py` 重新生成全部资产（帧图 + 精灵图 + APNG + GIF 一次性全导）。

## 限制

- **系统托盘、.ico、.icns 是静态资源，播不了动画**——动画只用于前端 UI（标题栏、启动页、关于页）。
- 煽翅帧是位图，放大到 200px 以上会有轻微锯齿；128px 精灵图适合 ≤40px 的图标位。
- APNG 在部分旧版 WebView 不支持；用 CSS 精灵图方案兼容性最好。
