import { describe, expect, it } from 'vitest';
import {
  ensureMemoryMeta,
  memoryEntryKey,
  parseMemoryMeta,
  serializeMemoryMeta,
} from './memoryMeta';

const entry = (content: string, tags: string[] = []) => ({ content, tags });

describe('memoryEntryKey', () => {
  it('is stable across tag order and whitespace', () => {
    expect(memoryEntryKey('preferences', entry('Uses  pnpm', ['b', 'a']))).toBe(
      memoryEntryKey('preferences', entry(' uses pnpm ', ['a', 'b']))
    );
  });

  it('changes when category, tags or content changes', () => {
    const base = memoryEntryKey('preferences', entry('uses pnpm'));
    expect(memoryEntryKey('project', entry('uses pnpm'))).not.toBe(base);
    expect(memoryEntryKey('preferences', entry('uses pnpm', ['tool']))).not.toBe(base);
    expect(memoryEntryKey('preferences', entry('uses npm'))).not.toBe(base);
  });
});

describe('memory metadata', () => {
  const now = new Date('2026-12-01T00:00:00.000Z');

  it('round-trips through JSON', () => {
    const meta = {
      version: 1 as const,
      entries: { abc: { createdAt: now.toISOString(), lastSeenAt: now.toISOString() } },
    };
    expect(parseMemoryMeta(serializeMemoryMeta(meta))).toEqual(meta);
  });

  it('ignores malformed metadata', () => {
    expect(parseMemoryMeta('not json')).toEqual({ version: 1, entries: {} });
    expect(
      parseMemoryMeta(
        JSON.stringify({ version: 2, entries: { abc: { createdAt: now.toISOString() } } })
      )
    ).toEqual({ version: 1, entries: {} });
  });

  it('adds first-seen timestamps only for new entries', () => {
    const categories = [{ category: 'preferences', entries: [entry('uses pnpm')] }];
    const first = ensureMemoryMeta({ version: 1, entries: {} }, categories, now);
    expect(first.changed).toBe(true);

    const key = memoryEntryKey('preferences', entry('uses pnpm'));
    expect(first.meta.entries[key]).toEqual({
      createdAt: now.toISOString(),
      lastSeenAt: now.toISOString(),
    });

    const later = new Date('2026-12-02T00:00:00.000Z');
    const second = ensureMemoryMeta(first.meta, categories, later);
    expect(second.changed).toBe(true);
    expect(second.meta.entries[key]).toEqual({
      createdAt: now.toISOString(),
      lastSeenAt: later.toISOString(),
    });

    const third = ensureMemoryMeta(second.meta, categories, later);
    expect(third.changed).toBe(false);
    expect(third.meta.entries[key]).toEqual(second.meta.entries[key]);
  });
});
