import { describe, expect, it } from 'vitest';
import { searchMemories } from './memorySearch';
import type { MemoryEpisode } from './memoryEpisodes';
import type { MemoryEntry } from './memoryFiles';

const entry = (id: string, content: string, tags: string[] = []): MemoryEntry => ({
  id,
  content,
  tags,
});

const episode = (id: string, title: string, summary: string): MemoryEpisode => ({
  id,
  title,
  summary,
  tags: ['session'],
  createdAt: '2026-11-30T12:00:00.000Z',
  source: 'session',
});

const categories = [
  {
    scope: 'global' as const,
    category: 'preferences',
    entries: [entry('entry-0', 'uses pnpm for package management', ['tooling'])],
  },
  {
    scope: 'local' as const,
    category: 'project',
    entries: [entry('entry-1', 'memory files live in .crane/memory')],
  },
];

const episodes = [
  {
    scope: 'local' as const,
    episodes: [episode('session-1', 'Memory work', 'Added episode editing to the settings page')],
  },
];

describe('searchMemories', () => {
  it('returns nothing for an empty query', () => {
    expect(searchMemories('   ', categories, episodes)).toEqual([]);
  });

  it('finds entries by content and tag', () => {
    expect(searchMemories('pnpm', categories, episodes)).toMatchObject([
      { kind: 'memory', scope: 'global', title: 'tooling', category: 'preferences' },
    ]);
    expect(searchMemories('tooling', categories, episodes)).toHaveLength(1);
  });

  it('finds episodes by title and summary', () => {
    expect(searchMemories('episode editing', categories, episodes)).toMatchObject([
      { kind: 'episode', scope: 'local', title: 'Memory work' },
    ]);
  });

  it('requires every term to match', () => {
    expect(searchMemories('pnpm missing', categories, episodes)).toEqual([]);
  });

  it('respects the result limit', () => {
    expect(searchMemories('memory', categories, episodes, 1)).toHaveLength(1);
  });
});
