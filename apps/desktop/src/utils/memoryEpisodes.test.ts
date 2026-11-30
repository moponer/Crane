import { describe, expect, it } from 'vitest';
import {
  createEpisode,
  parseEpisodes,
  serializeEpisodes,
  type MemoryEpisode,
} from './memoryEpisodes';

const episode: MemoryEpisode = {
  id: 'ep-1',
  title: 'Refactored memory UI',
  summary: 'Added global/local scopes and raw editing.',
  tags: ['memory', 'ui'],
  createdAt: '2026-11-30T12:00:00.000Z',
  source: 'manual',
};

describe('parseEpisodes', () => {
  it('parses JSONL episodes', () => {
    const raw = `${JSON.stringify(episode)}\n`;
    expect(parseEpisodes(raw)).toEqual([episode]);
  });

  it('skips blank, malformed and incomplete lines', () => {
    const raw = [
      '',
      '{not json',
      JSON.stringify({ id: 'ep-2', title: 'Missing summary' }),
      JSON.stringify(episode),
    ].join('\n');
    expect(parseEpisodes(raw)).toEqual([episode]);
  });

  it('normalizes missing optional fields', () => {
    const raw = `${JSON.stringify({ id: 'ep-3', title: 'T', summary: 'S' })}\n`;
    expect(parseEpisodes(raw)).toEqual([
      {
        id: 'ep-3',
        title: 'T',
        summary: 'S',
        tags: [],
        createdAt: '1970-01-01T00:00:00.000Z',
        source: 'manual',
      },
    ]);
  });
});

describe('serializeEpisodes', () => {
  it('round-trips episodes', () => {
    expect(parseEpisodes(serializeEpisodes([episode]))).toEqual([episode]);
  });

  it('writes an empty string for an empty log', () => {
    expect(serializeEpisodes([])).toBe('');
  });
});

describe('createEpisode', () => {
  it('trims text, normalizes tags and defaults to manual source', () => {
    const created = createEpisode({
      title: '  Title  ',
      summary: ' Summary ',
      tags: [' one ', '', 'two'],
    });
    expect(created.title).toBe('Title');
    expect(created.summary).toBe('Summary');
    expect(created.tags).toEqual(['one', 'two']);
    expect(created.source).toBe('manual');
    expect(created.id).toMatch(/^[a-z0-9]+-[a-z0-9]+$/);
    expect(Number.isNaN(Date.parse(created.createdAt))).toBe(false);
  });
});
