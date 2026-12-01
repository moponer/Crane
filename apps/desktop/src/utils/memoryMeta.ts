import type { MemoryEntry } from './memoryFiles';

export const MEMORY_META_FILE = '.crane-memory-meta.json';
export const DEFAULT_MEMORY_EXPIRY_DAYS = 30;

export interface MemoryEntryMeta {
  createdAt: string;
  lastSeenAt: string;
}

export interface MemoryMetaFile {
  version: 1;
  entries: Record<string, MemoryEntryMeta>;
}

export interface MemoryMetaCategory {
  category: string;
  entries: Array<Pick<MemoryEntry, 'content' | 'tags'>>;
}

function hash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = (Math.imul(h2 + code, 0x85ebca6b) ^ (h2 >>> 13)) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/** Stable id that survives raw-file whitespace changes but follows content edits. */
export function memoryEntryKey(
  category: string,
  entry: Pick<MemoryEntry, 'content' | 'tags'>
): string {
  const tags = [...entry.tags].map((tag) => tag.toLowerCase()).sort().join('\u0001');
  const content = entry.content.replace(/\s+/g, ' ').trim().toLowerCase();
  return hash(`${category}\u0002${tags}\u0002${content}`);
}

export function emptyMemoryMeta(): MemoryMetaFile {
  return { version: 1, entries: {} };
}

export function parseMemoryMeta(raw: string | null): MemoryMetaFile {
  if (!raw) return emptyMemoryMeta();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return emptyMemoryMeta();
    const candidate = parsed as { version?: unknown; entries?: unknown };
    if (candidate.version !== 1 || !candidate.entries || typeof candidate.entries !== 'object') {
      return emptyMemoryMeta();
    }
    const entries: Record<string, MemoryEntryMeta> = {};
    for (const [key, value] of Object.entries(candidate.entries as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const record = value as { createdAt?: unknown; lastSeenAt?: unknown };
      if (typeof record.createdAt !== 'string' || typeof record.lastSeenAt !== 'string') continue;
      if (!Number.isFinite(Date.parse(record.createdAt))) continue;
      entries[key] = { createdAt: record.createdAt, lastSeenAt: record.lastSeenAt };
    }
    return { version: 1, entries };
  } catch {
    return emptyMemoryMeta();
  }
}

export function serializeMemoryMeta(meta: MemoryMetaFile): string {
  const entries: Record<string, MemoryEntryMeta> = {};
  for (const [key, value] of Object.entries(meta.entries).sort(([a], [b]) => a.localeCompare(b))) {
    entries[key] = { createdAt: value.createdAt, lastSeenAt: value.lastSeenAt };
  }
  return `${JSON.stringify({ version: 1, entries }, null, 2)}\n`;
}

/** Add first-seen timestamps for entries that are not yet in the sidecar. */
export function ensureMemoryMeta(
  meta: MemoryMetaFile,
  categories: MemoryMetaCategory[],
  now: Date = new Date()
): { meta: MemoryMetaFile; changed: boolean } {
  const timestamp = now.toISOString();
  const entries = { ...meta.entries };
  let changed = false;

  for (const group of categories) {
    for (const entry of group.entries) {
      const key = memoryEntryKey(group.category, entry);
      const existing = entries[key];
      if (existing) {
        if (existing.lastSeenAt !== timestamp) {
          entries[key] = { ...existing, lastSeenAt: timestamp };
          changed = true;
        }
        continue;
      }
      entries[key] = { createdAt: timestamp, lastSeenAt: timestamp };
      changed = true;
    }
  }

  return { meta: { version: 1, entries }, changed };
}
