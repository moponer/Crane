/**
 * Crane 煽翅动画图标（React 组件）—— 真·形变逐帧版
 *
 * 身体完全静止，只有翅膀在扇：
 * - 每帧从母版形变出完整的鸟，翼根带 35% 基础摆幅、翼尖 100%
 * - 没有 clipPath 切割、没有重影、没有断口
 * - 没有飞入动画
 *
 * 用法：
 *   <CraneAnimated size={28} />
 *   <CraneAnimated size={40} flapDuration={0.9} />
 *
 * 依赖：需要 crane-flap-sprite.png 与组件同目录（或传 spriteUrl 指定路径）。
 * 注意：系统托盘 / .ico 是静态资源，动画只在前端 UI 生效。
 */
import { useId } from 'react';

interface CraneAnimatedProps {
  size?: number | string;
  className?: string;
  flapDuration?: number;    // 煽翅周期（秒），默认 1.2
  spriteUrl?: string;       // 精灵图路径，默认 './crane-flap-sprite.png'
}

const FRAMES = 16;
const SPRITE_W = 2048; // 16 × 128

export function CraneAnimated({
  size = 28,
  className = '',
  flapDuration = 1.2,
  spriteUrl = './crane-flap-sprite.png',
}: CraneAnimatedProps) {
  const raw = useId().replace(/:/g, '');
  const animId = `crane-${raw}`;
  const px = typeof size === 'number' ? `${size}px` : size;
  const scale =
    typeof size === 'number'
      ? size / 128
      : null;
  const spriteWidth = scale !== null ? `${SPRITE_W * scale}px` : `calc(${SPRITE_W} / 128 * ${px})`;
  const endOffset =
    scale !== null
      ? `-${(SPRITE_W - 128) * scale}px`
      : `calc(-${SPRITE_W - 128} / 128 * ${px})`;

  const css = `
    .${animId}-root {
      display:inline-block; width:${px}; height:${px};
      background-image:url('${spriteUrl}');
      background-size:${spriteWidth} ${px};
      background-repeat:no-repeat;
      animation:${animId}-flap ${flapDuration}s steps(${FRAMES - 1}) infinite;
    }
    @keyframes ${animId}-flap {
      from { background-position:0 0; }
      to   { background-position:${endOffset} 0; }
    }
  `;

  return <span className={`${animId}-root ${className}`}><style>{css}</style></span>;
}

export default CraneAnimated;
