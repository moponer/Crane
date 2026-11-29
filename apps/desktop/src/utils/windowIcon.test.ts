import { describe, expect, it } from 'vitest';
import { getTrayIconFilename, getWindowIconFilename } from './windowIcon';

describe('getWindowIconFilename', () => {
  it.each([
    ['darwin', 'icon.icns'],
    ['win32', 'icon.ico'],
    ['linux', 'icon.png'],
  ] as const)('uses the native icon for %s', (platform, expected) => {
    expect(getWindowIconFilename(platform)).toBe(expected);
  });

  it('uses the cross-platform PNG fallback', () => {
    expect(getWindowIconFilename('freebsd')).toBe('icon.png');
  });
});

describe('getTrayIconFilename', () => {
  it('uses the white-background ICO on Windows', () => {
    expect(getTrayIconFilename('win32')).toBe('icon.ico');
  });

  it('uses the template icon on macOS and PNG elsewhere', () => {
    expect(getTrayIconFilename('darwin')).toBe('iconTemplate.png');
    expect(getTrayIconFilename('linux')).toBe('icon.png');
  });
});
