import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HintsFileAccess } from './hintsFileAccess';

describe('HintsFileAccess', () => {
  let temp: string;
  let access: HintsFileAccess;

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-hints-'));
    access = new HintsFileAccess();
  });

  afterEach(async () => {
    await fs.rm(temp, { recursive: true, force: true });
  });

  it('reports a missing hints file', async () => {
    const result = await access.read(temp);
    expect(result).toMatchObject({ found: false, error: null });
    expect(result.filePath).toBe(path.join(await fs.realpath(temp), '.cranehints'));
  });

  it('writes and reads .cranehints in the given directory', async () => {
    expect(await access.write(temp, 'project guidance')).toBe(true);
    const result = await access.read(temp);
    expect(result.found).toBe(true);
    expect(result.file).toBe('project guidance');
    expect(await fs.readFile(path.join(temp, '.cranehints'), 'utf8')).toBe('project guidance');
  });

  it('falls back to a legacy .goosehints file', async () => {
    await fs.writeFile(path.join(temp, '.goosehints'), 'legacy guidance', 'utf8');
    const result = await access.read(temp);
    expect(result.found).toBe(true);
    expect(result.file).toBe('legacy guidance');
    expect(result.filePath).toBe(path.join(await fs.realpath(temp), '.goosehints'));
  });

  it('truncates existing content when the new hint is shorter', async () => {
    expect(await access.write(temp, 'a long hint that must not leave a tail behind')).toBe(true);
    expect(await access.write(temp, 'short')).toBe(true);
    expect(await fs.readFile(path.join(temp, '.cranehints'), 'utf8')).toBe('short');
    expect((await access.read(temp)).file).toBe('short');
  });

  it('rejects a symbolic link that escapes the directory', async () => {
    await fs.writeFile(path.join(temp, 'secret'), 'secret', 'utf8');
    await fs.symlink('secret', path.join(temp, '.cranehints'));
    const result = await access.read(temp);
    expect(result.found).toBe(false);
    expect(result.error).toContain('symbolic link');
    expect(await access.write(temp, 'overwrite')).toBe(false);
  });

  it('rejects a path that is not a directory', async () => {
    const filePath = path.join(temp, 'not-a-dir');
    await fs.writeFile(filePath, 'x', 'utf8');
    expect((await access.read(filePath)).found).toBe(false);
    expect(await access.write(filePath, 'x')).toBe(false);
  });
});
