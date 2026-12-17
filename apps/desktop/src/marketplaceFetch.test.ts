import { describe, expect, it, vi } from 'vitest';
import {
  fetchMarketplaceText,
  isAllowedMarketplaceUrl,
  type NamedFetcher,
} from './marketplaceFetch';

const INDEX_URL = 'https://raw.githubusercontent.com/moponer/Crane/main/marketplace/index.json';

function fetcher(name: string, impl: NamedFetcher['fetch']): NamedFetcher {
  return { name, fetch: impl };
}

describe('isAllowedMarketplaceUrl', () => {
  it('accepts known market hosts over https', () => {
    expect(isAllowedMarketplaceUrl(INDEX_URL)).toBe(true);
    expect(isAllowedMarketplaceUrl('https://cdn.jsdelivr.net/gh/a/b@main/index.json')).toBe(true);
    expect(isAllowedMarketplaceUrl('https://gitee.com/cena926/crane/raw/main/index.json')).toBe(
      true
    );
  });

  it('accepts caller-trusted first-party origins', () => {
    const cloudOrigin = 'https://hermix.cssso.com';
    expect(
      isAllowedMarketplaceUrl(
        `${cloudOrigin}/api/v1/marketplace/assets/demo/1.0.0/index.js`,
        [cloudOrigin]
      )
    ).toBe(true);
    expect(
      isAllowedMarketplaceUrl('https://evil.example/asset.js', [cloudOrigin])
    ).toBe(false);
  });

  it('rejects unknown hosts, plain http and garbage', () => {
    expect(isAllowedMarketplaceUrl('https://example.com/index.json')).toBe(false);
    expect(isAllowedMarketplaceUrl('http://raw.githubusercontent.com/a/b')).toBe(false);
    expect(isAllowedMarketplaceUrl('file:///C:/tmp/index.json')).toBe(false);
    expect(isAllowedMarketplaceUrl('not a url')).toBe(false);
  });
});

describe('fetchMarketplaceText', () => {
  it('returns the body from the first successful channel', async () => {
    const net = vi.fn(async () => ({ status: 200, text: '{"ok":true}' }));
    const node = vi.fn(async () => ({ status: 200, text: 'unused' }));

    const result = await fetchMarketplaceText(INDEX_URL, [
      fetcher('net', net),
      fetcher('node', node),
    ]);

    expect(result).toEqual({ ok: true, status: 200, body: '{"ok":true}' });
    expect(node).not.toHaveBeenCalled();
  });

  it('falls back to the next channel when the first one throws', async () => {
    const net = vi.fn(async () => {
      throw new Error('ERR_PROXY_CONNECTION_FAILED');
    });
    const node = vi.fn(async () => ({ status: 200, text: 'fallback' }));

    const result = await fetchMarketplaceText(INDEX_URL, [
      fetcher('net', net),
      fetcher('node', node),
    ]);

    expect(result).toEqual({ ok: true, status: 200, body: 'fallback' });
    expect(net).toHaveBeenCalledOnce();
    expect(node).toHaveBeenCalledOnce();
  });

  it('reports every channel failure', async () => {
    const result = await fetchMarketplaceText(INDEX_URL, [
      fetcher('net', async () => ({ status: 502, text: '' })),
      fetcher('node', async () => {
        throw new Error('ENOTFOUND');
      }),
    ]);

    expect(result.ok).toBe(false);
    expect(result.status).toBe(0);
    expect(result.error).toContain('net: HTTP 502');
    expect(result.error).toContain('node: ENOTFOUND');
  });

  it('refuses to fetch a host outside the allowlist', async () => {
    const spy = vi.fn(async () => ({ status: 200, text: 'leak' }));
    const result = await fetchMarketplaceText('https://evil.example/x.json', [
      fetcher('net', spy),
    ]);

    expect(result.ok).toBe(false);
    expect(result.error).toBe('host not allowed');
    expect(spy).not.toHaveBeenCalled();
  });

  it('aborts a channel that hangs past the timeout', async () => {
    const result = await fetchMarketplaceText(
      INDEX_URL,
      [
        fetcher(
          'net',
          (_url, signal) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(new Error('aborted')));
            })
        ),
      ],
      20
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain('net: aborted');
  });
});
