import { describe, expect, it } from 'vitest';
import {
  buildSessionEpisode,
  createEpisode,
  parseEpisodes,
  serializeEpisodes,
  type MemoryEpisode,
} from './memoryEpisodes';
import type { Message } from '../types/message';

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

describe('buildSessionEpisode', () => {
  const message = (role: Message['role'], text: string, userVisible = true): Message => ({
    role,
    content: [{ type: 'text', text }],
    created: 0,
    metadata: { agentVisible: true, userVisible },
  });

  it('derives title and summary from the session', () => {
    const episode = buildSessionEpisode({
      sessionId: 'abc-123',
      sessionName: '  Memory work  ',
      messages: [
        message('user', 'Please fix the memory page'),
        message('assistant', 'I added episode editing.'),
        message('assistant', 'All tests pass.'),
      ],
      project: 'crane',
    });
    expect(episode).toMatchObject({
      id: 'session-abc-123',
      title: 'Memory work',
      summary: 'All tests pass.',
      tags: ['session', 'crane'],
      source: 'session',
    });
  });

  it('falls back to the first user message and sanitizes ids', () => {
    const episode = buildSessionEpisode({
      sessionId: 'session/with:chars',
      messages: [message('user', 'What changed?'), message('assistant', 'Nothing yet.')],
    });
    expect(episode?.id).toBe('session-session-with-chars');
    expect(episode?.title).toBe('What changed?');
    expect(episode?.tags).toEqual(['session']);
  });

  it('ignores hidden messages and returns null when nothing is visible', () => {
    expect(
      buildSessionEpisode({
        sessionId: 's1',
        messages: [message('assistant', 'internal', false)],
      })
    ).toBeNull();
  });
});
