import { describe, expect, it } from 'vitest';

import { correlationRef, createLogger } from '../logger';

describe('Remote Host logger redaction', () => {
  it('drops tokens, keys, prompts, paths and tool output from log fields', () => {
    const lines: Array<Record<string, unknown>> = [];
    const logger = createLogger((_level, _message, fields) => lines.push(fields));

    logger.info('prompt accepted', {
      connection: 'abcdef12',
      session: 'deadbeef',
      code: 'end_turn',
      count: 3,
      // None of the following may reach a log sink.
      accessToken: 'secret-token-value',
      refreshToken: 'secret-refresh',
      privateKey: 'cHJpdmF0ZQ',
      prompt: 'please delete my files',
      workspacePath: 'C:\\Users\\me\\secret-project',
      toolOutput: 'stdout from a tool',
    });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual({
      connection: 'abcdef12',
      session: 'deadbeef',
      code: 'end_turn',
      count: 3,
    });
    expect(JSON.stringify(lines)).not.toContain('secret');
    expect(JSON.stringify(lines)).not.toContain('delete');
    expect(JSON.stringify(lines)).not.toContain('Users');
  });

  it('drops fields whose value is not a short safe token', () => {
    const lines: Array<Record<string, unknown>> = [];
    const logger = createLogger((_level, _message, fields) => lines.push(fields));
    logger.warn('frame too large', {
      reason: 'C:\\Users\\me\\project with spaces',
      code: 'FRAME_TOO_LARGE',
    });
    expect(lines[0]).toEqual({ code: 'FRAME_TOO_LARGE' });
  });

  it('flattens multi-line messages and exposes non-reversible correlation ids', () => {
    const messages: string[] = [];
    const logger = createLogger((_level, message) => messages.push(message));
    logger.error('line one\nline two\tline three');
    expect(messages[0]).toBe('line one line two line three');
    expect(correlationRef('crane:session-id')).toHaveLength(8);
    expect(correlationRef('crane:session-id')).not.toContain('crane');
    expect(correlationRef(undefined)).toBeUndefined();
  });
});
