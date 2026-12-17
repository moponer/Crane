import { describe, expect, it } from 'vitest';
import { dirName } from './previewPath';

describe('dirName', () => {
  it('returns the directory for windows and unix paths', () => {
    expect(dirName('G:\\安全管理系统\\宜陆危运_数据接口操作文档.md')).toBe('G:\\安全管理系统');
    expect(dirName('/home/user/docs/a.md')).toBe('/home/user/docs');
  });

  it('keeps drive roots whole', () => {
    expect(dirName('C:\\file.txt')).toBe('C:\\');
  });

  it('returns the input when there is no separator', () => {
    expect(dirName('file.txt')).toBe('file.txt');
  });
});
