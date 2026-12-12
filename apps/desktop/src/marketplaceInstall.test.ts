import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  installMarketplacePackage,
  resolveInstallDir,
  resolveTargetPath,
  sanitizeSegment,
  type MarketplaceInstallIO,
} from './marketplaceInstall';

function createIO(overrides: Partial<MarketplaceInstallIO> = {}): MarketplaceInstallIO & {
  writes: Array<{ file: string; data: string }>;
  removed: string[];
  commands: Array<{ dir: string; command: string; args: string[] }>;
} {
  const writes: Array<{ file: string; data: string }> = [];
  const removed: string[] = [];
  const commands: Array<{ dir: string; command: string; args: string[] }> = [];
  return {
    root: 'C:\\root',
    fetchText: vi.fn(async (url: string) => `body of ${url}`),
    mkdir: vi.fn(async () => undefined),
    writeFile: vi.fn(async (file: string, data: string) => {
      writes.push({ file, data });
    }),
    removeDir: vi.fn(async (dir: string) => {
      removed.push(dir);
    }),
    runCommand: vi.fn(async (dir: string, command: string, args: string[]) => {
      commands.push({ dir, command, args });
      return { code: 0, stdout: '', stderr: '' };
    }),
    writes,
    removed,
    commands,
    ...overrides,
  } as MarketplaceInstallIO & {
    writes: Array<{ file: string; data: string }>;
    removed: string[];
    commands: Array<{ dir: string; command: string; args: string[] }>;
  };
}

const files = [
  { path: 'package.json', url: 'https://raw.githubusercontent.com/o/r/main/ext/package.json' },
  { path: 'src/server.mjs', url: 'https://raw.githubusercontent.com/o/r/main/ext/src/server.mjs' },
];

describe('marketplaceInstall', () => {
  it('sanitizes path segments so ids and versions cannot escape the root', () => {
    expect(sanitizeSegment('crane-notify')).toBe('crane-notify');
    expect(sanitizeSegment('../../etc')).toBe('etc');
    expect(sanitizeSegment('1.2.3')).toBe('1.2.3');
    expect(() => sanitizeSegment('..')).toThrow();
    expect(() => sanitizeSegment('   ')).toThrow();
  });

  it('installs into a versioned directory', () => {
    expect(resolveInstallDir('C:\\root', 'crane-notify', '0.1.0')).toBe(
      'C:\\root\\crane-notify@0.1.0'
    );
  });

  it('rejects absolute and escaping install file paths', () => {
    expect(resolveTargetPath('C:\\root\\ext', 'src/server.mjs')).toBe(
      'C:\\root\\ext\\src\\server.mjs'
    );
    expect(() => resolveTargetPath('C:\\root\\ext', '../evil.mjs')).toThrow(/not allowed/);
    expect(() => resolveTargetPath('C:\\root\\ext', '/abs.mjs')).toThrow(/relative/);
    expect(() => resolveTargetPath('C:\\root\\ext', 'C:/abs.mjs')).toThrow(/relative/);
    expect(() => resolveTargetPath('C:\\root\\ext', 'src/../../evil.mjs')).toThrow();
  });

  it('downloads every file into the install dir', async () => {
    const io = createIO();
    const result = await installMarketplacePackage(
      { id: 'crane-notify', version: '0.1.0', files },
      io
    );

    expect(result).toEqual({
      dir: 'C:\\root\\crane-notify@0.1.0',
      fileCount: 2,
      depsInstalled: false,
    });
    expect(io.writes.map((w) => w.file)).toEqual([
      'C:\\root\\crane-notify@0.1.0\\package.json',
      'C:\\root\\crane-notify@0.1.0\\src\\server.mjs',
    ]);
    expect(io.writes[1].data).toContain('src/server.mjs');
    expect(io.commands).toHaveLength(0);
    // 安装前先清空目标目录，避免残留旧版本文件
    expect(io.removed).toContain('C:\\root\\crane-notify@0.1.0');
  });

  it('runs npm install when the entry needs dependencies', async () => {
    const io = createIO();
    const result = await installMarketplacePackage(
      { id: 'crane-notify', version: '0.1.0', files, installDeps: true },
      io
    );

    expect(result.depsInstalled).toBe(true);
    expect(io.commands).toEqual([
      {
        dir: 'C:\\root\\crane-notify@0.1.0',
        command: 'npm',
        args: ['install', '--omit=dev', '--no-audit', '--no-fund'],
      },
    ]);
  });

  it('fails and cleans up when a download returns an error', async () => {
    const io = createIO({
      fetchText: vi.fn(async (url: string) => {
        if (url.endsWith('server.mjs')) throw new Error('HTTP 404 for ' + url);
        return 'ok';
      }) as unknown as MarketplaceInstallIO['fetchText'],
    });

    await expect(
      installMarketplacePackage({ id: 'crane-notify', version: '0.1.0', files }, io)
    ).rejects.toThrow(/HTTP 404/);
    // 首次清理 + 失败后清理
    expect(io.removed.filter((dir) => dir === 'C:\\root\\crane-notify@0.1.0')).toHaveLength(2);
  });

  it('fails and cleans up when npm install exits non-zero', async () => {
    const io = createIO({
      runCommand: vi.fn(async () => ({ code: 1, stdout: '', stderr: 'npm ERR! network' })),
    });

    await expect(
      installMarketplacePackage({ id: 'crane-notify', version: '0.1.0', files, installDeps: true }, io)
    ).rejects.toThrow(/npm install failed.*npm ERR! network/);
    expect(io.removed.filter((dir) => dir === 'C:\\root\\crane-notify@0.1.0')).toHaveLength(2);
  });

  it('rejects entries without files', async () => {
    const io = createIO();
    await expect(
      installMarketplacePackage({ id: 'x', version: '1', files: [] }, io)
    ).rejects.toThrow(/no install files/);
  });

  it('writes files whose sha256 matches and refuses mismatched content', async () => {
    const body = 'console.log(1)\n';
    const goodHash = createHash('sha256').update(body, 'utf8').digest('hex');
    const ok = createIO({ fetchText: vi.fn(async () => body) });
    const okResult = await installMarketplacePackage(
      {
        id: 'hashed',
        version: '1.0.0',
        files: [{ path: 'index.js', url: 'https://cloud.example/a', sha256: goodHash }],
      },
      ok
    );
    expect(okResult.fileCount).toBe(1);
    expect(ok.writes[0].data).toBe(body);

    const bad = createIO({ fetchText: vi.fn(async () => body) });
    await expect(
      installMarketplacePackage(
        {
          id: 'hashed',
          version: '1.0.0',
          files: [{ path: 'index.js', url: 'https://cloud.example/a', sha256: '0'.repeat(64) }],
        },
        bad
      )
    ).rejects.toThrow(/sha256 mismatch/);
    // 失败后清理半成品目录
    expect(bad.removed.filter((dir) => dir === 'C:\\root\\hashed@1.0.0')).toHaveLength(2);
    expect(bad.writes).toHaveLength(0);
  });
});
