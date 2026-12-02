import { describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import {
  defaultFileScanRoot,
  hasExecutableExtension,
  isPathInside,
  isPathInsideAny,
  isSafePreviewOpenExtension,
} from './rendererPathPolicy';

const sep = path.sep;
const home = os.homedir();
const join = path.join;

// 路径比较在 Windows 上不区分大小写；测试里按平台归一后断言。
const ci = process.platform === 'win32';
const p = (value: string) => (ci ? value.toLowerCase() : value);

describe('isPathInside', () => {
  it('accepts paths inside the root', () => {
    expect(isPathInside(join(home, 'a', 'b.txt'), home)).toBe(true);
    expect(isPathInside(home, home)).toBe(true);
  });

  it('is case-insensitive on Windows only', () => {
    if (process.platform === 'win32') {
      const flipped = home.toLowerCase() === home ? home.toUpperCase() : home.toLowerCase();
      expect(isPathInside(join(flipped, 'f.txt'), home)).toBe(true);
    } else {
      expect(isPathInside('/HOME/f.txt', '/home')).toBe(false);
    }
  });

  it('rejects sibling prefixes and outside paths', () => {
    // /home-evil 不在 /home 内
    expect(isPathInside(p(`${home}-evil`), home)).toBe(false);
    expect(isPathInside(p(`${sep}Windows${sep}System32`), home)).toBe(false);
    expect(isPathInside(p(`${sep}Windows`), home)).toBe(false);
  });

  it('handles forward slashes on Windows', () => {
    if (process.platform === 'win32') {
      const forward = home.replace(/\\/g, '/') + '/sub/file.txt';
      expect(isPathInside(forward, home)).toBe(true);
    }
  });
});

describe('isPathInsideAny', () => {
  it('ignores empty roots', () => {
    expect(isPathInsideAny(join(home, 'f'), [null, undefined, home])).toBe(true);
    expect(isPathInsideAny(join(home, 'f'), [null, undefined])).toBe(false);
  });
});

describe('hasExecutableExtension', () => {
  it('flags script and binary extensions', () => {
    for (const file of ['a.exe', 'b.bat', 'c.cmd', 'd.ps1', 'e.js', 'f.vbs', 'g.scr']) {
      expect(hasExecutableExtension(file), file).toBe(true);
    }
  });

  it('passes safe extensions', () => {
    expect(hasExecutableExtension('a.md')).toBe(false);
    expect(hasExecutableExtension('b.png')).toBe(false);
    expect(hasExecutableExtension('c.txt')).toBe(false);
  });
});

describe('isSafePreviewOpenExtension', () => {
  it('allows images, pdf and documents', () => {
    expect(isSafePreviewOpenExtension('a.png')).toBe(true);
    expect(isSafePreviewOpenExtension('b.PDF')).toBe(true);
    expect(isSafePreviewOpenExtension('c.md')).toBe(true);
    expect(isSafePreviewOpenExtension('d.ts')).toBe(true);
  });

  it('blocks script-like files that preview:read can still show as text', () => {
    expect(isSafePreviewOpenExtension('a.js')).toBe(false);
    expect(isSafePreviewOpenExtension('b.ps1')).toBe(false);
    expect(isSafePreviewOpenExtension('c.sh')).toBe(false);
    expect(isSafePreviewOpenExtension('d.py')).toBe(false);
    expect(isSafePreviewOpenExtension('e.exe')).toBe(false);
  });
});

describe('defaultFileScanRoot', () => {
  it('is the parent of the home directory', () => {
    expect(defaultFileScanRoot()).toBe(path.dirname(home));
  });
});
