import type { MemoryEpisode } from './memoryEpisodes';

export type MemoryExportScope = 'global' | 'local';

export interface MemoryExportInput {
  scope: MemoryExportScope;
  categories: Record<string, string>;
  episodes: MemoryEpisode[];
}

export interface MemoryExportData {
  version: 1;
  exportedAt: string;
  scopes: Record<MemoryExportScope, { categories: Record<string, string>; episodes: MemoryEpisode[] }>;
}

const SCOPES: MemoryExportScope[] = ['global', 'local'];
const CATEGORY_PATTERN = /^[A-Za-z0-9._-]+$/;
const EPISODE_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCategoryMap(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  const categories: Record<string, string> = {};
  for (const [name, content] of Object.entries(value)) {
    if (!CATEGORY_PATTERN.test(name) || typeof content !== 'string') return null;
    categories[name] = content;
  }
  return categories;
}

function parseEpisode(value: unknown): MemoryEpisode | null {
  if (!isRecord(value)) return null;
  const { id, title, summary, tags, createdAt, source } = value;
  if (
    typeof id !== 'string' ||
    !EPISODE_ID_PATTERN.test(id) ||
    typeof title !== 'string' ||
    typeof summary !== 'string' ||
    !Array.isArray(tags) ||
    typeof createdAt !== 'string' ||
    (source !== 'manual' && source !== 'session')
  ) {
    return null;
  }
  const parsedTags = tags.filter((tag): tag is string => typeof tag === 'string');
  if (parsedTags.length !== tags.length) return null;
  return { id, title, summary, tags: parsedTags, createdAt, source };
}

/** Validate an exported backup before writing anything. Returns null when unusable. */
export function parseMemoryExport(raw: string): MemoryExportData | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.scopes)) return null;

  const scopes = {} as MemoryExportData['scopes'];
  for (const scope of SCOPES) {
    const entry = value.scopes[scope];
    if (!isRecord(entry)) return null;
    const categories = parseCategoryMap(entry.categories);
    if (!categories || !Array.isArray(entry.episodes)) return null;
    const episodes: MemoryEpisode[] = [];
    for (const rawEpisode of entry.episodes) {
      const episode = parseEpisode(rawEpisode);
      if (!episode) return null;
      episodes.push(episode);
    }
    scopes[scope] = { categories, episodes };
  }

  return {
    version: 1,
    exportedAt: typeof value.exportedAt === 'string' ? value.exportedAt : '',
    scopes,
  };
}

/** Build a single backup document for both memory scopes, keeping the raw category files. */
export function buildMemoryExport(
  inputs: MemoryExportInput[],
  exportedAt: Date = new Date()
): MemoryExportData {
  const scopes = {
    global: { categories: {} as Record<string, string>, episodes: [] as MemoryEpisode[] },
    local: { categories: {} as Record<string, string>, episodes: [] as MemoryEpisode[] },
  };

  for (const input of inputs) {
    if (!SCOPES.includes(input.scope)) continue;
    scopes[input.scope].categories = { ...input.categories };
    scopes[input.scope].episodes = [...input.episodes];
  }

  return {
    version: 1,
    exportedAt: exportedAt.toISOString(),
    scopes,
  };
}

/** `crane-memory-2026-12-01.json` — stable, sortable, and safe on Windows. */
export function memoryExportFileName(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `crane-memory-${year}-${month}-${day}.json`;
}
