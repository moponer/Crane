import type { MemoryEpisode } from './memoryEpisodes';
import type { MemoryEntry } from './memoryFiles';

export type MemorySearchScope = 'global' | 'local';
export type MemorySearchKind = 'memory' | 'episode';

export interface MemorySearchInputCategory {
  scope: MemorySearchScope;
  category: string;
  entries: MemoryEntry[];
}

export interface MemorySearchInputEpisodes {
  scope: MemorySearchScope;
  episodes: MemoryEpisode[];
}

export interface MemorySearchResult {
  id: string;
  scope: MemorySearchScope;
  kind: MemorySearchKind;
  title: string;
  snippet: string;
  tags: string[];
  /** Present for memory hits: the category file the entry came from. */
  category?: string;
}

function makeSnippet(text: string, term: string, radius = 60): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const index = term ? clean.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (index < 0) return clean.length <= radius * 2 ? clean : `${clean.slice(0, radius * 2)}…`;
  const start = Math.max(0, index - radius);
  const end = Math.min(clean.length, index + term.length + radius);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

export function searchMemories(
  query: string,
  categories: MemorySearchInputCategory[],
  episodeGroups: MemorySearchInputEpisodes[],
  limit = 30
): MemorySearchResult[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];

  const matches = (haystack: string): boolean => {
    const value = haystack.toLowerCase();
    return terms.every((term) => value.includes(term));
  };

  const results: MemorySearchResult[] = [];
  for (const group of categories) {
    for (const entry of group.entries) {
      const haystack = [entry.content, ...entry.tags, group.category].join('\n');
      if (!matches(haystack)) continue;
      results.push({
        id: `memory-${group.scope}-${group.category}-${entry.id}`,
        scope: group.scope,
        kind: 'memory',
        title: entry.tags.length > 0 ? entry.tags.join(', ') : group.category,
        category: group.category,
        snippet: makeSnippet(entry.content, terms[0]),
        tags: entry.tags,
      });
    }
  }

  for (const group of episodeGroups) {
    for (const episode of group.episodes) {
      const haystack = [episode.title, episode.summary, ...episode.tags].join('\n');
      if (!matches(haystack)) continue;
      results.push({
        id: `episode-${group.scope}-${episode.id}`,
        scope: group.scope,
        kind: 'episode',
        title: episode.title,
        snippet: makeSnippet(episode.summary, terms[0]),
        tags: episode.tags,
      });
    }
  }

  return results.slice(0, limit);
}
