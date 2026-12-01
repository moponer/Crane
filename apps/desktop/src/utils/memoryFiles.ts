/**
 * Goose/MCP memory files are plain text: one file per category (`<category>.txt`).
 * Each entry is an optional `# tag1 tag2` line followed by the content lines,
 * then a blank line separator. See goose-mcp `crates/goose-mcp/src/memory/mod.rs`.
 *
 * Crane keeps this format verbatim so the Memory Inspector and the engine's
 * `remember_memory` / `retrieve_memories` tools can share the same files.
 */

export interface MemoryEntry {
  id: string;
  tags: string[];
  content: string;
}

const UNTAGGED = 'untagged';

/** Parse a category file into entries. Malformed/empty blocks are ignored. */
export function parseMemoryFile(raw: string): MemoryEntry[] {
  const blocks = raw.split('\n\n');
  const entries: MemoryEntry[] = [];

  for (const block of blocks) {
    if (!block || !block.trim()) continue;

    const lines = block.trimStart().split('\n');
    const first = lines[0] ?? '';
    let tags: string[] = [];
    let contentLines: string[];

    if (first.startsWith('#')) {
      tags = first.slice(1).split(/\s+/).filter(Boolean);
      contentLines = lines.slice(1);
    } else {
      contentLines = lines;
    }

    const content = contentLines.join('\n').trimEnd();
    if (!content.trim()) continue;

    entries.push({
      id: `entry-${entries.length}`,
      tags,
      content,
    });
  }

  return entries;
}

/** Serialize entries back into the exact format goose expects. */
export function serializeMemoryFile(entries: MemoryEntry[]): string {
  return entries
    .map((entry) => {
      const tagLine = entry.tags.length ? `# ${entry.tags.join(' ')}\n` : '';
      return `${tagLine}${entry.content.trimEnd()}\n`;
    })
    .join('\n');
}

/** Flatten entries into the map shape returned by retrieve_memories. */
export function groupEntriesByTag(entries: MemoryEntry[]): Record<string, string[]> {
  const grouped: Record<string, string[]> = {};
  for (const entry of entries) {
    const key = entry.tags.length ? entry.tags.join(' ') : UNTAGGED;
    const contentLines = entry.content.split('\n');
    grouped[key] = [...(grouped[key] ?? []), ...contentLines];
  }
  return grouped;
}

/** Split a user-typed tag list ("a, b c") into individual tags. */
export function parseMemoryTags(input: string): string[] {
  const trimmed = input.trim();
  return trimmed ? trimmed.split(/[,\s]+/).filter(Boolean) : [];
}

/** Replace one entry in place so the rest keep their ids and order. */
export function replaceMemoryEntry(
  entries: MemoryEntry[],
  id: string,
  update: { tags: string[]; content: string }
): MemoryEntry[] {
  return entries.map((entry) =>
    entry.id === id
      ? { ...entry, tags: [...update.tags], content: update.content.trimEnd() }
      : entry
  );
}

/** Drop one entry, leaving the remaining entries untouched. */
export function removeMemoryEntry(entries: MemoryEntry[], id: string): MemoryEntry[] {
  return entries.filter((entry) => entry.id !== id);
}

/** Validate a category name against the engine's rules (single filename component). */
export function isValidCategory(category: string): boolean {
  if (!category || category === '*' || category === '.' || category === '..') return false;
  if (/[/\\:]/.test(category)) return false;
  const base = category.split('.')[0].trim().replace(/[ .]+$/, '');
  const upper = base.toUpperCase();
  const reserved = ['CON', 'PRN', 'AUX', 'NUL', 'CLOCK$'];
  if (reserved.includes(upper)) return false;
  return !(/^COM[1-9]$/.test(upper) || /^LPT[1-9]$/.test(upper));
}
