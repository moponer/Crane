import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GlobalHintsFileAccess } from './globalHintsFileAccess';

describe('GlobalHintsFileAccess', () => {
  let temp: string;
  let configRoot: string;
  let access: GlobalHintsFileAccess;

  beforeEach(async () => {
    temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'crane-global-hints-')));
    configRoot = path.join(temp, 'Crane', 'crane');
    access = new GlobalHintsFileAccess({ configRoot });
  });

  afterEach(async () => {
    await fs.rm(temp, { recursive: true, force: true });
  });

  it('reports the preferred path when no global hints exist', async () => {
    const result = await access.read('hints');
    expect(result).toMatchObject({
      file: '',
      error: null,
      found: false,
      filePath: path.join(configRoot, 'config', '.cranehints'),
    });
  });

  it('writes and reads global hints under the config directory', async () => {
    expect(await access.write('hints', 'be concise\n')).toBe(true);

    const filePath = path.join(configRoot, 'config', '.cranehints');
    expect(await fs.readFile(filePath, 'utf8')).toBe('be concise\n');
    expect(await access.read('hints')).toMatchObject({
      file: 'be concise\n',
      filePath,
      error: null,
      found: true,
    });
  });

  it('truncates existing content when the new hint is shorter', async () => {
    expect(await access.write('hints', 'a long global hint that must not leave a tail behind')).toBe(
      true
    );
    expect(await access.write('hints', 'short')).toBe(true);
    expect(await fs.readFile(path.join(configRoot, 'config', '.cranehints'), 'utf8')).toBe('short');
    expect(await access.read('hints')).toMatchObject({ file: 'short', found: true });
  });

  it('prefers .cranehints over legacy .goosehints', async () => {
    const configDir = path.join(configRoot, 'config');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(path.join(configDir, '.goosehints'), 'legacy', 'utf8');
    await fs.writeFile(path.join(configDir, '.cranehints'), 'new', 'utf8');

    expect(await access.read('hints')).toMatchObject({ file: 'new', found: true });
    expect(await access.write('hints', 'updated')).toBe(true);
    expect(await fs.readFile(path.join(configDir, '.goosehints'), 'utf8')).toBe('legacy');
  });

  it('updates an existing legacy hints file in the config root', async () => {
    await fs.mkdir(configRoot, { recursive: true });
    const filePath = path.join(configRoot, '.goosehints');
    await fs.writeFile(filePath, 'old global hints', 'utf8');

    expect(await access.read('hints')).toMatchObject({ file: 'old global hints', filePath });
    expect(await access.write('hints', 'new global hints')).toBe(true);
    expect(await fs.readFile(filePath, 'utf8')).toBe('new global hints');
    await expect(fs.stat(path.join(configRoot, 'config', '.cranehints'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('writes and reads AGENTS.md', async () => {
    expect(await access.write('agents', '# Crane\nReply in Chinese.\n')).toBe(true);

    const filePath = path.join(configRoot, 'config', 'AGENTS.md');
    expect(await fs.readFile(filePath, 'utf8')).toBe('# Crane\nReply in Chinese.\n');
    expect(await access.read('agents')).toMatchObject({ file: '# Crane\nReply in Chinese.\n', filePath });
  });

  it('refuses symbolic links', async () => {
    const configDir = path.join(configRoot, 'config');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(path.join(temp, 'secret.txt'), 'secret', 'utf8');
    await fs.symlink(path.join(temp, 'secret.txt'), path.join(configDir, '.cranehints'));

    const result = await access.read('hints');
    expect(result.error).toContain('not a regular file');
    expect(await access.write('hints', 'ignored')).toBe(false);
    expect(await fs.readFile(path.join(temp, 'secret.txt'), 'utf8')).toBe('secret');
  });
});
