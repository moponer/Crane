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
