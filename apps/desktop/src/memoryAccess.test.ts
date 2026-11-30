import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCraneConfigRoot, MemoryAccess } from './memoryAccess';
import { parseMemoryFile } from './utils/memoryFiles';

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
});
