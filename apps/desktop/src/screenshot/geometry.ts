/**
 * Pure geometry helpers for the screenshot overlay.
 *
 * Kept free of DOM/Electron access so the selection math can be unit tested.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export const RESIZE_HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** Build a normalized rect (non-negative width/height) from two drag points. */
export function rectFromPoints(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/** Clamp a rect so it stays fully inside `bounds` (position only, size preserved). */
export function clampRectToBounds(rect: Rect, bounds: Size): Rect {
  const width = Math.min(rect.width, bounds.width);
  const height = Math.min(rect.height, bounds.height);
  return {
    x: Math.min(Math.max(rect.x, 0), Math.max(0, bounds.width - width)),
    y: Math.min(Math.max(rect.y, 0), Math.max(0, bounds.height - height)),
    width,
    height,
  };
}

/** Move a rect by a delta, keeping it inside the bounds. */
export function moveRect(rect: Rect, dx: number, dy: number, bounds: Size): Rect {
  return clampRectToBounds({ ...rect, x: rect.x + dx, y: rect.y + dy }, bounds);
}

/**
 * Resize a rect by dragging `handle` to `point`.
 * The rect is kept inside `bounds` and never smaller than `minSize`.
 */
export function resizeRect(
  rect: Rect,
  handle: ResizeHandle,
  point: Point,
  bounds: Size,
  minSize = 4
): Rect {
  const left = rect.x;
  const top = rect.y;
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;

  const x = Math.min(Math.max(point.x, 0), bounds.width);
  const y = Math.min(Math.max(point.y, 0), bounds.height);

  let nextLeft = left;
  let nextTop = top;
  let nextRight = right;
  let nextBottom = bottom;

  if (handle.includes('w')) nextLeft = Math.min(x, right - minSize);
  if (handle.includes('e')) nextRight = Math.max(x, left + minSize);
  if (handle.includes('n')) nextTop = Math.min(y, bottom - minSize);
  if (handle.includes('s')) nextBottom = Math.max(y, top + minSize);

  return {
    x: nextLeft,
    y: nextTop,
    width: Math.max(minSize, nextRight - nextLeft),
    height: Math.max(minSize, nextBottom - nextTop),
  };
}

/** Return the handle under `point`, or null. `tolerance` is in CSS pixels. */
export function hitTestHandle(
  rect: Rect,
  point: Point,
  tolerance = 8
): ResizeHandle | null {
  const { x, y, width, height } = rect;
  const cx = x + width / 2;
  const cy = y + height / 2;
  const handles: Record<ResizeHandle, Point> = {
    nw: { x, y },
    n: { x: cx, y },
    ne: { x: x + width, y },
    e: { x: x + width, y: cy },
    se: { x: x + width, y: y + height },
    s: { x: cx, y: y + height },
    sw: { x, y: y + height },
    w: { x, y: cy },
  };

  for (const handle of RESIZE_HANDLES) {
    const h = handles[handle];
    if (Math.abs(point.x - h.x) <= tolerance && Math.abs(point.y - h.y) <= tolerance) {
      return handle;
    }
  }
  return null;
}

/** True when `point` is inside the rect. */
export function pointInRect(rect: Rect, point: Point): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

/** Arrow head as a triangle path, pointing from `from` to `to`. */
export function arrowHeadPoints(from: Point, to: Point, size = 12): [Point, Point, Point] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = Math.PI / 7;
  const p1 = {
    x: to.x - size * Math.cos(angle - spread),
    y: to.y - size * Math.sin(angle - spread),
  };
  const p2 = {
    x: to.x - size * Math.cos(angle + spread),
    y: to.y - size * Math.sin(angle + spread),
  };
  return [to, p1, p2];
}

/** Intersect a rect with the display bounds; returns null when empty. */
export function intersectRect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

/** Format a selection size for the overlay badge, e.g. `320 × 180`. */
export function formatSelectionSize(rect: Rect): string {
  return `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
}
