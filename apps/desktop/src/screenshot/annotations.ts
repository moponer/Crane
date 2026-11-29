/**
 * Annotation model + canvas drawing for the screenshot overlay.
 *
 * All drawing happens in CSS-pixel coordinates; callers pre-scale the context
 * (for the device pixel ratio in the overlay, or the export scale factor).
 */

import { arrowHeadPoints, type Point, type Rect } from './geometry';

export type ScreenshotTool = 'select' | 'rect' | 'ellipse' | 'arrow' | 'pen' | 'text' | 'mosaic';

export type Annotation =
  | { type: 'rect'; rect: Rect; color: string; lineWidth: number }
  | { type: 'ellipse'; rect: Rect; color: string; lineWidth: number }
  | { type: 'arrow'; from: Point; to: Point; color: string; lineWidth: number }
  | { type: 'pen'; points: Point[]; color: string; lineWidth: number }
  | { type: 'text'; position: Point; text: string; color: string; fontSize: number }
  | { type: 'mosaic'; rect: Rect };

/**
 * Annotation palette. These are pixel colors baked into the exported PNG, so
 * they intentionally do not come from theme tokens (a var(--color-*) cannot be
 * sampled by canvas). Keep this the single source for annotation colors.
 */
export const ANNOTATION_COLORS = [
  '#e03e3e',
  '#2383e2',
  '#0f7b6c',
  '#d9730d',
  '#ffffff',
  '#191919',
] as const;

export const DEFAULT_ANNOTATION_COLOR = ANNOTATION_COLORS[0];
export const DEFAULT_LINE_WIDTH = 3;
export const DEFAULT_FONT_SIZE = 18;
/** Mosaic block size in CSS pixels. */
export const MOSAIC_BLOCK_SIZE = 10;

export interface DrawOptions {
  /** Mosaic block size in the current context's coordinate system. */
  mosaicBlockSize?: number;
}

/** Paint one committed annotation. The context must already be positioned. */
export function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  annotation: Annotation,
  options: DrawOptions = {}
): void {
  const previousSmoothing = ctx.imageSmoothingEnabled;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (annotation.type) {
    case 'rect': {
      ctx.strokeStyle = annotation.color;
      ctx.lineWidth = annotation.lineWidth;
      ctx.strokeRect(
        annotation.rect.x,
        annotation.rect.y,
        annotation.rect.width,
        annotation.rect.height
      );
      break;
    }
    case 'ellipse': {
      const { x, y, width, height } = annotation.rect;
      ctx.strokeStyle = annotation.color;
      ctx.lineWidth = annotation.lineWidth;
      ctx.beginPath();
      ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'arrow': {
      ctx.strokeStyle = annotation.color;
      ctx.fillStyle = annotation.color;
      ctx.lineWidth = annotation.lineWidth;
      ctx.beginPath();
      ctx.moveTo(annotation.from.x, annotation.from.y);
      ctx.lineTo(annotation.to.x, annotation.to.y);
      ctx.stroke();
      const [tip, left, right] = arrowHeadPoints(
        annotation.from,
        annotation.to,
        Math.max(10, annotation.lineWidth * 4)
      );
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(left.x, left.y);
      ctx.lineTo(right.x, right.y);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'pen': {
      if (annotation.points.length < 2) break;
      ctx.strokeStyle = annotation.color;
      ctx.lineWidth = annotation.lineWidth;
      ctx.beginPath();
      ctx.moveTo(annotation.points[0].x, annotation.points[0].y);
      for (const point of annotation.points.slice(1)) {
        ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();
      break;
    }
    case 'text': {
      ctx.fillStyle = annotation.color;
      ctx.font = `600 ${annotation.fontSize}px "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif`;
      ctx.textBaseline = 'top';
      const lines = annotation.text.split('\n');
      lines.forEach((line, index) => {
        ctx.fillText(line, annotation.position.x, annotation.position.y + index * annotation.fontSize * 1.35);
      });
      break;
    }
    case 'mosaic': {
      if (annotation.rect.width < 1 || annotation.rect.height < 1) break;
      applyMosaic(ctx, annotation.rect, options.mosaicBlockSize ?? MOSAIC_BLOCK_SIZE);
      break;
    }
  }

  ctx.restore();
  ctx.imageSmoothingEnabled = previousSmoothing;
}

/**
 * Pixelate `rect` on the context's own canvas. Sampling from the target canvas
 * means previously drawn annotations inside the region are pixelated too, which
 * matches what the user sees in the preview.
 */
export function applyMosaic(ctx: CanvasRenderingContext2D, rect: Rect, blockSize: number): void {
  const canvas = ctx.canvas;
  const block = Math.max(2, Math.round(blockSize));
  const sw = Math.max(1, Math.round(rect.width));
  const sh = Math.max(1, Math.round(rect.height));
  const tw = Math.max(1, Math.floor(sw / block));
  const th = Math.max(1, Math.floor(sh / block));

  const temp = document.createElement('canvas');
  temp.width = tw;
  temp.height = th;
  const tempCtx = temp.getContext('2d');
  if (!tempCtx) return;

  // The context may be scaled (devicePixelRatio) and translated (export crop).
  // Sample in device pixels using the live transform instead of assuming CSS px.
  const matrix = ctx.getTransform();
  const scaleX = matrix.a || 1;
  const scaleY = matrix.d || 1;
  const sourceX = rect.x * scaleX + matrix.e;
  const sourceY = rect.y * scaleY + matrix.f;

  tempCtx.drawImage(
    canvas,
    Math.round(sourceX),
    Math.round(sourceY),
    Math.max(1, Math.round(sw * scaleX)),
    Math.max(1, Math.round(sh * scaleY)),
    0,
    0,
    tw,
    th
  );

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(temp, 0, 0, tw, th, rect.x, rect.y, sw, sh);
  ctx.restore();
}

/** Draw the dimmed mask outside the selection and the selection border. */
export function drawSelectionFrame(
  ctx: CanvasRenderingContext2D,
  viewport: { width: number; height: number },
  selection: Rect | null,
  options: {
    maskColor: string;
    borderColor: string;
    handleFill: string;
    handleStroke: string;
    handleSize?: number;
  }
): void {
  const { width, height } = viewport;
  ctx.save();

  if (!selection) {
    ctx.fillStyle = options.maskColor;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
    return;
  }

  // Dim everything except the selection using the even-odd fill rule.
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.rect(selection.x, selection.y, selection.width, selection.height);
  ctx.fillStyle = options.maskColor;
  ctx.fill('evenodd');

  ctx.strokeStyle = options.borderColor;
  ctx.lineWidth = 1;
  ctx.strokeRect(
    selection.x + 0.5,
    selection.y + 0.5,
    Math.max(0, selection.width - 1),
    Math.max(0, selection.height - 1)
  );

  const size = options.handleSize ?? 8;
  const half = size / 2;
  const points: Point[] = [
    { x: selection.x, y: selection.y },
    { x: selection.x + selection.width / 2, y: selection.y },
    { x: selection.x + selection.width, y: selection.y },
    { x: selection.x + selection.width, y: selection.y + selection.height / 2 },
    { x: selection.x + selection.width, y: selection.y + selection.height },
    { x: selection.x + selection.width / 2, y: selection.y + selection.height },
    { x: selection.x, y: selection.y + selection.height },
    { x: selection.x, y: selection.y + selection.height / 2 },
  ];

  for (const point of points) {
    ctx.beginPath();
    ctx.rect(point.x - half, point.y - half, size, size);
    ctx.fillStyle = options.handleFill;
    ctx.fill();
    ctx.strokeStyle = options.handleStroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.restore();
}
