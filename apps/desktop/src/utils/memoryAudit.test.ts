import { describe, expect, it } from 'vitest';
import { auditMemories } from './memoryAudit';
import type { MemoryEpisode } from './memoryEpisodes';
import type { MemoryEntry } from './memoryFiles';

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
