import { describe, expect, it } from 'vitest';
import { parseGrepLines } from './grep-output';

describe('parseGrepLines', () => {
  it('splits engine grep hits into path, line and snippet', () => {
    expect(
      parseGrepLines(
        'src/main.ts:12: const value = 1;\nC:\\work\\app.rs:304: fn main() {}\n'
      )
    ).toEqual([
      { kind: 'match', path: 'src/main.ts', line: 12, text: 'const value = 1;' },
      { kind: 'match', path: 'C:\\work\\app.rs', line: 304, text: 'fn main() {}' },
    ]);
  });

  it('keeps footers and no-match messages verbatim', () => {
    expect(
      parseGrepLines(
        'No matches for "x" in . (3 file(s) scanned).\n\n[truncated: showing 2 of 9 matching lines]'
      )
    ).toEqual([
      { kind: 'plain', text: 'No matches for "x" in . (3 file(s) scanned).' },
      { kind: 'plain', text: '' },
      { kind: 'plain', text: '[truncated: showing 2 of 9 matching lines]' },
    ]);
  });
});
