import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCraneConfigRoot, MemoryAccess } from './memoryAccess';
import { parseMemoryFile } from './utils/memoryFiles';
import { MEMORY_META_FILE, memoryEntryKey } from './utils/memoryMeta';

describe('getCraneConfigRoot', () => {
  it('uses Crane/Crane/crane on Windows', () => {
    expect(getCraneConfigRoot('C:\\Users\\Me\\AppData\\Roaming', 'win32')).toBe(
      path.join('C:\\Users\\Me\\AppData\\Roaming', 'Crane', 'crane')
    );
  });

  it('uses appData/crane elsewhere', () => {
    expect(getCraneConfigRoot('/home/me/.config', 'linux')).toBe(
      path.join('/home/me/.config', 'crane')
    );
  });
});

describe('MemoryAccess', () => {
  let temp: string;
  let configRoot: string;
  let workingDirectory: string;
  let access: MemoryAccess;

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-memory-'));
    configRoot = path.join(temp, 'config-root');
    workingDirectory = path.join(temp, 'workspace');
    await fs.mkdir(workingDirectory, { recursive: true });
    access = new MemoryAccess({ configRoot });
  });

  afterEach(async () => {
    await fs.rm(temp, { recursive: true, force: true });
  });

  it('returns empty list when no memory directories exist', async () => {
    expect(await access.listCategories('global')).toEqual([]);
    expect(await access.listCategories('local', workingDirectory)).toEqual([]);
  });

  it('lists, reads, writes and deletes global categories', async () => {
    const dir = path.join(configRoot, 'config', 'memory');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'preferences.txt'), '# pref\nuses pnpm\n', 'utf8');

    const list = await access.listCategories('global');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'preferences', scope: 'global', entryCount: 1 });

    const raw = await access.readCategory('preferences', 'global');
    expect(parseMemoryFile(raw ?? '')).toEqual([
      { id: 'entry-0', tags: ['pref'], content: 'uses pnpm' },
    ]);

    expect(await access.writeCategory('project', 'global', '# tag\nvalue\n')).toBe(true);
    expect(await access.readCategory('project', 'global')).toBe('# tag\nvalue\n');

    expect(await access.deleteCategory('project', 'global')).toBe(true);
    expect(await access.readCategory('project', 'global')).toBeNull();
  });

  it('writes local memories under .crane/memory of the working directory', async () => {
    expect(await access.writeCategory('notes', 'local', 'hello\n', workingDirectory)).toBe(true);
    const file = path.join(workingDirectory, '.crane', 'memory', 'notes.txt');
    expect(await fs.readFile(file, 'utf8')).toBe('hello\n');
    expect(await access.listCategories('local', workingDirectory)).toHaveLength(1);
  });

  it('rejects paths that escape the memory directory', async () => {
    await expect(access.readCategory('..\\evil', 'global')).rejects.toThrow(
      'Memory path escaped its directory'
    );
  });

  it('stores first-seen metadata in a sidecar file without changing memory files', async () => {
    const dir = path.join(configRoot, 'config', 'memory');
    await fs.mkdir(dir, { recursive: true });
    const raw = '# pref\nuses pnpm\n';
    await fs.writeFile(path.join(dir, 'preferences.txt'), raw, 'utf8');

    const meta = await access.ensureMeta('global');
    const key = memoryEntryKey('preferences', { content: 'uses pnpm', tags: ['pref'] });
    expect(meta.entries[key]).toMatchObject({
      createdAt: expect.any(String),
      lastSeenAt: expect.any(String),
    });
    expect(await fs.readFile(path.join(dir, MEMORY_META_FILE), 'utf8')).toContain(key);
    expect(await fs.readFile(path.join(dir, 'preferences.txt'), 'utf8')).toBe(raw);
    expect((await access.ensureMeta('global')).entries[key].createdAt).toBe(meta.entries[key].createdAt);
  });

  it('stores local metadata under .crane/memory', async () => {
    expect(await access.writeCategory('notes', 'local', 'hello world\n', workingDirectory)).toBe(
      true
    );
    await access.ensureMeta('local', workingDirectory);
    const filePath = path.join(workingDirectory, '.crane', 'memory', MEMORY_META_FILE);
    expect(await fs.readFile(filePath, 'utf8')).toContain('"version": 1');
  });

  it('adds, lists and deletes local episodes in JSONL', async () => {
    const first = {
      id: 'ep-1',
      title: 'First work',
      summary: 'Did something',
      tags: ['a'],
      createdAt: '2026-11-30T10:00:00.000Z',
      source: 'manual' as const,
    };
    const second = { ...first, id: 'ep-2', title: 'Second work' };

    expect(await access.addEpisode(first, 'local', workingDirectory)).toBe(true);
    expect(await access.addEpisode(second, 'local', workingDirectory)).toBe(true);
    expect(await access.listEpisodes('local', workingDirectory)).toEqual([first, second]);

    const filePath = path.join(workingDirectory, '.crane', 'memory', 'episodes.jsonl');
    expect(await fs.readFile(filePath, 'utf8')).toBe(
      `${JSON.stringify(first)}\n${JSON.stringify(second)}\n`
    );

    expect(await access.deleteEpisode('ep-1', 'local', workingDirectory)).toBe(true);
    expect(await access.listEpisodes('local', workingDirectory)).toEqual([second]);
  });

  it('stores global episodes under the Crane config directory', async () => {
    const episode = {
      id: 'ep-global',
      title: 'Global note',
      summary: 'Applies everywhere',
      tags: [],
      createdAt: '2026-11-30T11:00:00.000Z',
      source: 'session' as const,
    };
    expect(await access.addEpisode(episode, 'global')).toBe(true);
    expect(await access.listEpisodes('global')).toEqual([episode]);
    const filePath = path.join(configRoot, 'config', 'memory', 'episodes.jsonl');
    expect(await fs.readFile(filePath, 'utf8')).toContain('Global note');
  });

  it('ignores duplicate episode ids', async () => {
    const episode = {
      id: 'ep-same',
      title: 'Same',
      summary: 'Once',
      tags: [],
      createdAt: '2026-11-30T12:00:00.000Z',
      source: 'manual' as const,
    };
    await access.addEpisode(episode, 'global');
    await access.addEpisode({ ...episode, title: 'Changed' }, 'global');
    expect(await access.listEpisodes('global')).toEqual([episode]);
  });

  it('upserts session episodes by id', async () => {
    const original = {
      id: 'session-1',
      title: 'First',
      summary: 'Old summary',
      tags: ['session'],
      createdAt: '2026-11-30T12:00:00.000Z',
      source: 'session' as const,
    };
    const updated = { ...original, summary: 'New summary' };

    expect(await access.upsertEpisode(original, 'local', workingDirectory)).toBe(true);
    expect(await access.upsertEpisode(updated, 'local', workingDirectory)).toBe(true);
    expect(await access.listEpisodes('local', workingDirectory)).toEqual([updated]);
  });
});
