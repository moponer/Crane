import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_REMOTE_BASE_URL, resolveAccountBaseUrl } from './remoteHostRuntime';

const prev = process.env.CRANE_REMOTE_BASE_URL;

afterEach(() => {
  if (prev === undefined) delete process.env.CRANE_REMOTE_BASE_URL;
  else process.env.CRANE_REMOTE_BASE_URL = prev;
});

describe('resolveAccountBaseUrl', () => {
  it('falls back to the public base URL when the setting is empty', () => {
    delete process.env.CRANE_REMOTE_BASE_URL;
    expect(resolveAccountBaseUrl('')).toBe(DEFAULT_REMOTE_BASE_URL);
    expect(resolveAccountBaseUrl('   ')).toBe(DEFAULT_REMOTE_BASE_URL);
  });

  it('uses the configured URL or the env override', () => {
    delete process.env.CRANE_REMOTE_BASE_URL;
    expect(resolveAccountBaseUrl('https://crane.example.com/')).toBe('https://crane.example.com/');
    process.env.CRANE_REMOTE_BASE_URL = 'https://env.example.com';
    expect(resolveAccountBaseUrl('https://crane.example.com/')).toBe('https://env.example.com');
  });
});
