import { describe, expect, it } from 'vitest';
import {
  groupEntriesByTag,
  isValidCategory,
  parseMemoryFile,
  parseMemoryTags,
  removeMemoryEntry,
  replaceMemoryEntry,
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


describe('parseMemoryTags', () => {
  it('splits on spaces and commas and drops blanks', () => {
    expect(parseMemoryTags(' a, b  c ')).toEqual(['a', 'b', 'c']);
    expect(parseMemoryTags('')).toEqual([]);
    expect(parseMemoryTags('   ')).toEqual([]);
  });
});

describe('replaceMemoryEntry', () => {
  it('replaces only the matching entry and keeps the others', () => {
    const entries = parseMemoryFile('# a\nfirst\n\nsecond\n');
    const next = replaceMemoryEntry(entries, 'entry-0', {
      tags: ['b'],
      content: 'updated\ntext',
    });

    expect(next).toEqual([
      { id: 'entry-0', tags: ['b'], content: 'updated\ntext' },
      { id: 'entry-1', tags: [], content: 'second' },
    ]);
    // The original list is not mutated.
    expect(entries[0].content).toBe('first');
  });

  it('leaves the list unchanged for an unknown id', () => {
    const entries = parseMemoryFile('only\n');
    expect(replaceMemoryEntry(entries, 'entry-9', { tags: [], content: 'x' })).toEqual(entries);
  });
});

describe('removeMemoryEntry', () => {
  it('drops the matching entry and keeps the rest in order', () => {
    const entries = parseMemoryFile('one\n\ntwo\n\nthree\n');
    const next = removeMemoryEntry(entries, 'entry-1');
    expect(next.map((entry) => entry.content)).toEqual(['one', 'three']);
  });

  it('returns the same entries for an unknown id', () => {
    const entries = parseMemoryFile('only\n');
    expect(removeMemoryEntry(entries, 'entry-7')).toEqual(entries);
  });
});
