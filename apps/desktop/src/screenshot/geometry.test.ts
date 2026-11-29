import { describe, expect, it } from 'vitest';
import {
  arrowHeadPoints,
  clampRectToBounds,
  formatSelectionSize,
  hitTestHandle,
  intersectRect,
  moveRect,
  pointInRect,
  rectFromPoints,
  resizeRect,
} from './geometry';

describe('screenshot geometry', () => {
  it('normalizes drag points regardless of direction', () => {
    expect(rectFromPoints({ x: 100, y: 80 }, { x: 20, y: 10 })).toEqual({
      x: 20,
      y: 10,
      width: 80,
      height: 70,
    });
  });

  it('clamps a rect into the viewport', () => {
    expect(clampRectToBounds({ x: -10, y: 90, width: 50, height: 50 }, { width: 100, height: 100 })).toEqual({
      x: 0,
      y: 50,
      width: 50,
      height: 50,
    });
  });

  it('moves a rect and stops at the edges', () => {
    const moved = moveRect({ x: 10, y: 10, width: 40, height: 40 }, 100, -100, {
      width: 100,
      height: 100,
    });
    expect(moved).toEqual({ x: 60, y: 0, width: 40, height: 40 });
  });

  it('resizes from each corner and edge', () => {
    const rect = { x: 10, y: 10, width: 40, height: 40 };
    const bounds = { width: 100, height: 100 };

    expect(resizeRect(rect, 'se', { x: 90, y: 90 }, bounds)).toEqual({
      x: 10,
      y: 10,
      width: 80,
      height: 80,
    });
    expect(resizeRect(rect, 'nw', { x: 0, y: 0 }, bounds)).toEqual({
      x: 0,
      y: 0,
      width: 50,
      height: 50,
    });
    expect(resizeRect(rect, 'e', { x: 80, y: 999 }, bounds)).toEqual({
      x: 10,
      y: 10,
      width: 70,
      height: 40,
    });
    expect(resizeRect(rect, 'n', { x: 999, y: 0 }, bounds)).toEqual({
      x: 10,
      y: 0,
      width: 40,
      height: 50,
    });
  });

  it('never produces a rect smaller than the minimum', () => {
    const tiny = resizeRect({ x: 10, y: 10, width: 40, height: 40 }, 'se', { x: 0, y: 0 }, {
      width: 100,
      height: 100,
    });
    expect(tiny.width).toBeGreaterThanOrEqual(4);
    expect(tiny.height).toBeGreaterThanOrEqual(4);
  });

  it('finds handles near corners and edges but not in the middle', () => {
    const rect = { x: 10, y: 10, width: 100, height: 50 };
    expect(hitTestHandle(rect, { x: 10, y: 10 })).toBe('nw');
    expect(hitTestHandle(rect, { x: 110, y: 35 })).toBe('e');
    expect(hitTestHandle(rect, { x: 60, y: 60 })).toBe('s');
    expect(hitTestHandle(rect, { x: 60, y: 35 })).toBeNull();
  });

  it('detects points inside a rect', () => {
    const rect = { x: 10, y: 10, width: 20, height: 20 };
    expect(pointInRect(rect, { x: 15, y: 15 })).toBe(true);
    expect(pointInRect(rect, { x: 5, y: 15 })).toBe(false);
  });

  it('builds an arrow head that points at the target', () => {
    const [tip, left, right] = arrowHeadPoints({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
    expect(tip).toEqual({ x: 100, y: 0 });
    expect(left.x).toBeLessThan(100);
    expect(right.x).toBeLessThan(100);
    expect(left.y).toBeGreaterThan(0);
    expect(right.y).toBeLessThan(0);
  });

  it('intersects rects and reports empty overlaps', () => {
    expect(
      intersectRect(
        { x: 0, y: 0, width: 50, height: 50 },
        { x: 20, y: 20, width: 50, height: 50 }
      )
    ).toEqual({ x: 20, y: 20, width: 30, height: 30 });
    expect(
      intersectRect(
        { x: 0, y: 0, width: 10, height: 10 },
        { x: 20, y: 20, width: 10, height: 10 }
      )
    ).toBeNull();
  });

  it('formats the selection badge size', () => {
    expect(formatSelectionSize({ x: 0, y: 0, width: 319.6, height: 180.2 })).toBe('320 × 180');
  });
});
