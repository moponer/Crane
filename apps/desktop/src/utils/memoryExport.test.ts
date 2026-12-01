import { describe, expect, it } from 'vitest';
import { buildMemoryExport, memoryExportFileName, parseMemoryExport } from './memoryExport';
import type { MemoryEpisode } from './memoryEpisodes';

const episode: MemoryEpisode = {
  id: 'session-1',
  title: 'Memory work',
  summary: 'Added entry editing',
  tags: ['session'],
  createdAt: '2026-11-30T12:00:00.000Z',
  source: 'session',
};

describe('buildMemoryExport', () => {
  it('keeps raw categories and episodes for both scopes', () => {
    const data = buildMemoryExport(
      [
        { scope: 'global', categories: { preferences: '# tools\nuses pnpm\n' }, episodes: [] },
        { scope: 'local', categories: { project: 'lives in .crane/memory\n' }, episodes: [episode] },
      ],
      new Date('2026-12-01T09:50:00.000Z')
    );

    expect(data.version).toBe(1);
    expect(data.exportedAt).toBe('2026-12-01T09:50:00.000Z');
    expect(data.scopes.global.categories).toEqual({ preferences: '# tools\nuses pnpm\n' });
    expect(data.scopes.local.categories).toEqual({ project: 'lives in .crane/memory\n' });
    expect(data.scopes.local.episodes).toEqual([episode]);
    expect(data.scopes.global.episodes).toEqual([]);
  });

  it('fills the missing scope with empty collections', () => {
    const data = buildMemoryExport([
      { scope: 'global', categories: { preferences: 'x\n' }, episodes: [] },
    ]);
    expect(data.scopes.local).toEqual({ categories: {}, episodes: [] });
  });
});

describe('memoryExportFileName', () => {
  it('is padded, sortable and unique per day', () => {
    expect(memoryExportFileName(new Date(2026, 0, 5))).toBe('crane-memory-2026-01-05.json');
    expect(memoryExportFileName(new Date(2026, 11, 31))).toBe('crane-memory-2026-12-31.json');
  });
});

describe('parseMemoryExport', () => {
  it('round-trips a backup produced by buildMemoryExport', () => {
    const data = buildMemoryExport(
      [
        { scope: 'global', categories: { preferences: 'uses pnpm\n' }, episodes: [] },
        { scope: 'local', categories: { project: 'local facts\n' }, episodes: [episode] },
      ],
      new Date('2026-12-01T09:50:00.000Z')
    );

    expect(parseMemoryExport(JSON.stringify(data))).toEqual(data);
  });

  it('rejects malformed input instead of partially importing it', () => {
    expect(parseMemoryExport('not json')).toBeNull();
    expect(parseMemoryExport(JSON.stringify({ version: 2, scopes: {} }))).toBeNull();
    expect(
      parseMemoryExport(
        JSON.stringify({
          version: 1,
          scopes: {
            global: { categories: { '../evil': 'x' }, episodes: [] },
            local: { categories: {}, episodes: [] },
          },
        })
      )
    ).toBeNull();
    expect(
      parseMemoryExport(
        JSON.stringify({
          version: 1,
          scopes: {
            global: { categories: {}, episodes: [{ id: 'x' }] },
            local: { categories: {}, episodes: [] },
          },
        })
      )
    ).toBeNull();
  });
});
