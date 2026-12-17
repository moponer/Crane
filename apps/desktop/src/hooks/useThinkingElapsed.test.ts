import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useThinkingElapsed } from './useThinkingElapsed';

describe('useThinkingElapsed', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts while active and stops when inactive', () => {
    const { result, rerender } = renderHook(
      ({ active }: { active: boolean }) => useThinkingElapsed(active),
      { initialProps: { active: true } }
    );

    expect(result.current).toBe(1);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(result.current).toBe(3);

    rerender({ active: false });
    expect(result.current).toBeNull();
  });

  it('restarts from zero on the next thinking phase', () => {
    const { result, rerender } = renderHook(
      ({ active }: { active: boolean }) => useThinkingElapsed(active),
      { initialProps: { active: true } }
    );
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(5);

    rerender({ active: false });
    rerender({ active: true });
    expect(result.current).toBe(1);
  });
});
