import { describe, expect, it } from 'vitest';
import { auditMemories } from './memoryAudit';
import type { MemoryEpisode } from './memoryEpisodes';
import type { MemoryEntry } from './memoryFiles';
import { memoryEntryKey, type MemoryMetaFile } from './memoryMeta';

const entry = (id: string, content: string): MemoryEntry => ({ id, content, tags: [] });
const episode = (id: string, title: string, summary: string): MemoryEpisode => ({
  id,
  title,
  summary,
  tags: [],
  createdAt: '2026-11-30T12:00:00.000Z',
  source: 'session',
});

describe('auditMemories', () => {
  it('reports no issues for clean data', () => {
    expect(
      auditMemories(
        [{ scope: 'global', category: 'preferences', entries: [entry('a', 'uses pnpm')] }],
        [{ scope: 'local', episodes: [episode('s1', 'Work', 'Did things')] }]
      )
    ).toEqual([]);
  });

  it('reports empty and short entries', () => {
    const issues = auditMemories(
      [
        { scope: 'global', category: 'empty', entries: [] },
        { scope: 'local', category: 'notes', entries: [entry('a', 'x')] },
      ],
      []
    );
    expect(issues.map((issue) => issue.kind)).toEqual(['emptyCategory', 'shortEntry']);
  });

  it('reports duplicate memory content across categories', () => {
    const issues = auditMemories(
      [
        { scope: 'global', category: 'one', entries: [entry('a', 'Uses  pnpm')] },
        { scope: 'local', category: 'two', entries: [entry('b', 'uses pnpm')] },
      ],
      []
    );
    expect(issues).toMatchObject([
      { kind: 'duplicateMemory', category: 'one', count: 2, labels: ['one', 'two'] },
    ]);
  });

  it('reports explicit contradictory claims', () => {
    const issues = auditMemories(
      [
        {
          scope: 'global',
          category: 'preferences',
          entries: [
            entry('a', 'Uses pnpm'),
            entry('b', 'Does not use pnpm'),
            entry('c', '偏好浅色主题'),
            entry('d', '不喜欢浅色主题'),
          ],
        },
      ],
      []
    );
    expect(issues.filter((issue) => issue.kind === 'contradiction')).toMatchObject([
      { count: 2, labels: ['uses pnpm', 'does not use pnpm'] },
      { count: 2, labels: ['偏好浅色主题', '不喜欢浅色主题'] },
    ]);
  });

  it('does not guess conflicts from unrelated or merely different claims', () => {
    const issues = auditMemories(
      [
        {
          scope: 'global',
          category: 'preferences',
          entries: [
            entry('a', 'uses pnpm'),
            entry('b', 'does not use npm'),
            entry('c', 'likes light theme'),
            entry('d', 'prefers dark theme'),
          ],
        },
      ],
      []
    );
    expect(issues).toEqual([]);
  });

  it('reports entries older than the expiry window', () => {
    const now = new Date('2026-12-01T00:00:00.000Z');
    const oldEntry = entry('old', 'uses pnpm');
    const meta: MemoryMetaFile = {
      version: 1,
      entries: {
        [memoryEntryKey('preferences', oldEntry)]: {
          createdAt: '2026-10-01T00:00:00.000Z',
          lastSeenAt: '2026-10-01T00:00:00.000Z',
        },
      },
    };
    const categories = [{ scope: 'global' as const, category: 'preferences', entries: [oldEntry] }];

    expect(auditMemories(categories, [], { meta: { global: meta }, now })).toMatchObject([
      { kind: 'staleMemory', category: 'preferences', count: 1, labels: ['preferences'] },
    ]);
    expect(
      auditMemories(categories, [], { meta: { global: meta }, now, expiryDays: 90 })
    ).toEqual([]);
    expect(auditMemories(categories, [], { now })).toEqual([]);
  });

  it('reports duplicate episodes', () => {
    const issues = auditMemories(
      [],
      [
        {
          scope: 'local',
          episodes: [
            episode('s1', 'Work', 'Did things'),
            episode('s2', 'Work', 'Did things'),
          ],
        },
      ]
    );
    expect(issues).toMatchObject([{ kind: 'duplicateEpisode', count: 2 }]);
  });
});
