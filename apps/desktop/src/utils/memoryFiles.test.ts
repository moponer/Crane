import { describe, expect, it } from 'vitest';
import {
  groupEntriesByTag,
  isValidCategory,
  parseMemoryFile,
  serializeMemoryFile,
} from './memoryFiles';

describe('parseMemoryFile', () => {
  it('parses tagged and untagged entries', () => {
    const raw = '# alpha beta\nfirst memory\n\nsecond memory\nline two\n';
    expect(parseMemoryFile(raw)).toEqual([
      { id: 'entry-0', tags: ['alpha', 'beta'], content: 'first memory' },
      { id: 'entry-1', tags: [], content: 'second memory\nline two' },
    ]);
  });

  it('ignores empty blocks', () => {
    expect(parseMemoryFile('\n\n\n# tag\nvalue\n\n\n')).toEqual([
      { id: 'entry-0', tags: ['tag'], content: 'value' },
    ]);
  });

  it('round-trips through serialize', () => {
    const entries = [
      { id: 'entry-0', tags: ['pref'], content: 'uses pnpm' },
      { id: 'entry-1', tags: [] as string[], content: 'line one\nline two' },
    ];
    const parsed = parseMemoryFile(serializeMemoryFile(entries));
    expect(parsed.map((e) => ({ tags: e.tags, content: e.content }))).toEqual(
      entries.map((e) => ({ tags: e.tags, content: e.content }))
    );
  });

  it('groups by tag like retrieve_memories', () => {
    const entries = parseMemoryFile('# alpha\nfirst\n\nplain\n\n# alpha\nsecond\n');
    expect(groupEntriesByTag(entries)).toEqual({
      alpha: ['first', 'second'],
      untagged: ['plain'],
    });
  });
});

describe('isValidCategory', () => {
  it('accepts a single filename component', () => {
    expect(isValidCategory('preferences')).toBe(true);
    expect(isValidCategory('project-notes')).toBe(true);
  });

  it('rejects path separators, wildcards and windows reserved names', () => {
    for (const bad of ['', '*', '.', '..', 'a/b', 'a\\b', 'C:foo', 'CON', 'com1']) {
      expect(isValidCategory(bad)).toBe(false);
    }
  });
});
