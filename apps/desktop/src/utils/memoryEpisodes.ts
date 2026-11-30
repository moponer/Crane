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
