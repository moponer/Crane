import { describe, expect, it } from 'vitest';
import { isNewerVersion, parseVersion } from './releaseCheck';

describe('releaseCheck', () => {
  it('parses versions with a v prefix and suffixes', () => {
    expect(parseVersion('v1.61.1')).toEqual([1, 61, 1]);
    expect(parseVersion('1.61.1-beta.2')).toEqual([1, 61, 1]);
  });

  it('compares numeric segments', () => {
    expect(isNewerVersion('1.61.1', '1.61.2')).toBe(true);
    expect(isNewerVersion('1.61.1', '1.62.0')).toBe(true);
    expect(isNewerVersion('1.61.1', 'v2.0.0')).toBe(true);
    expect(isNewerVersion('1.61.1', '1.61.1')).toBe(false);
    expect(isNewerVersion('1.61.1', '1.61.0')).toBe(false);
  });
});
