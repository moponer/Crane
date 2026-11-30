import type { Message } from '../types/message';

export type MemoryEpisodeSource = 'manual' | 'session';

export interface MemoryEpisode {
  id: string;
  title: string;
  summary: string;
  tags: string[];
  createdAt: string;
  source: MemoryEpisodeSource;
}

export const EPISODES_FILE = 'episodes.jsonl';

/** Parse the line-delimited episode log, skipping malformed or partial lines. */
export function parseEpisodes(raw: string): MemoryEpisode[] {
  const episodes: MemoryEpisode[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const value = JSON.parse(trimmed) as Partial<MemoryEpisode>;
      if (
        typeof value.id !== 'string' ||
        typeof value.title !== 'string' ||
        typeof value.summary !== 'string'
      ) {
        continue;
      }
      episodes.push({
        id: value.id,
        title: value.title,
        summary: value.summary,
        tags: Array.isArray(value.tags)
          ? value.tags.filter((tag): tag is string => typeof tag === 'string')
          : [],
        createdAt:
          typeof value.createdAt === 'string' ? value.createdAt : new Date(0).toISOString(),
        source: value.source === 'session' ? 'session' : 'manual',
      });
    } catch {
      // A truncated or hand-edited line should not hide the rest of the log.
    }
  }
  return episodes;
}

/** Serialize episodes as append-friendly JSONL. */
export function serializeEpisodes(episodes: MemoryEpisode[]): string {
  if (episodes.length === 0) return '';
  return `${episodes.map((episode) => JSON.stringify(episode)).join('\n')}\n`;
}

export interface CreateEpisodeInput {
  title: string;
  summary: string;
  tags?: string[];
  source?: MemoryEpisodeSource;
}

/** Build a new episode with a local id and ISO timestamp. */
export function createEpisode(input: CreateEpisodeInput): MemoryEpisode {
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    title: input.title.trim(),
    summary: input.summary.trim(),
    tags: (input.tags ?? []).map((tag) => tag.trim()).filter(Boolean),
    createdAt: new Date().toISOString(),
    source: input.source ?? 'manual',
  };
}

function visibleText(message: Message): string | null {
  if (message.metadata?.userVisible === false) return null;
  const parts = message.content
    .filter((item) => item.type === 'text' && typeof item.text === 'string')
    .map((item) => (item.type === 'text' ? item.text : ''))
    .map((text) => text.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts.join('\n') : null;
}

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

export interface BuildSessionEpisodeInput {
  sessionId: string;
  sessionName?: string | null;
  messages: Message[];
  project?: string;
}

/**
 * Derive a compact episode from a completed session. The session id becomes the
 * episode id so later turns update the same record instead of flooding the log.
 */
export function buildSessionEpisode(input: BuildSessionEpisodeInput): MemoryEpisode | null {
  const userTexts = input.messages
    .filter((message) => message.role === 'user')
    .map(visibleText)
    .filter((text): text is string => Boolean(text));
  const assistantTexts = input.messages
    .filter((message) => message.role === 'assistant')
    .map(visibleText)
    .filter((text): text is string => Boolean(text));

  if (userTexts.length === 0 && assistantTexts.length === 0) return null;

  const firstUser = userTexts[0] ?? '';
  const lastAssistant = assistantTexts[assistantTexts.length - 1] ?? '';
  const safeSessionId = input.sessionId.replace(/[^A-Za-z0-9_-]/g, '-');
  const tags = ['session'];
  const project = input.project?.trim();
  if (project) tags.push(project);

  return {
    id: `session-${safeSessionId}`,
    title: truncate(input.sessionName?.trim() || firstUser || 'Untitled session', 60),
    summary: truncate(lastAssistant || firstUser, 300),
    tags,
    createdAt: new Date().toISOString(),
    source: 'session',
  };
}
