import { describe, expect, it, vi } from 'vitest';
import {
  MarketplaceSync,
  indexCachePath,
  matchRevoked,
  type MarketplaceSyncOptions,
} from './marketplaceSync';
import type { NamedFetcher } from './marketplaceFetch';

function fetcher(body: string, status = 200): NamedFetcher {
  return { name: 'net', fetch: vi.fn(async () => ({ status, text: body })) };
}

function createOptions(
  overrides: Partial<MarketplaceSyncOptions> & { baseUrl?: string } = {}
): MarketplaceSyncOptions & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    baseUrl: 'https://cloud.example.com',
    cacheDir: 'C:\\cache',
    fetchers: [fetcher(JSON.stringify({ marketplace: 'crane', version: 1, updated_at: '', extensions: [] }))],
    readFile: async (file) => {
      const data = files.get(file);
      if (data === undefined) throw new Error('not found');
      return data;
    },
    writeFile: async (file, data) => {
      files.set(file, data);
    },
    mkdir: async () => undefined,
    files,
    ...overrides,
  } as MarketplaceSyncOptions & { files: Map<string, string> };
}

describe('matchRevoked', () => {
  it('matches installed versions and treats unresolvable versions as revoked', () => {
    const installed = [
      { name: 'a', version: '1.0.0' },
      { name: 'b', version: '2.0.0' },
      { name: 'c', version: null },
      { name: 'd', version: '1.0.0' },
    ];
    const revoked = [
      { id: 'a', version: '1.0.0' },
      { id: 'c', version: '9.9.9' },
    ];
    expect(matchRevoked(installed, revoked)).toEqual([
      { id: 'a', version: '1.0.0' },
      { id: 'c', version: '9.9.9' },
    ]);
  });
});

describe('MarketplaceSync', () => {
  it('caches the last-good index and marks stale on network failure', async () => {
    const options = createOptions();
    const sync = new MarketplaceSync(options);
    const first = await sync.sync();
    expect(first.stale).toBe(false);
    expect(first.index?.version).toBe(1);
    expect(options.files.get(indexCachePath('C:\\cache'))).toBeDefined();

    const offline = new MarketplaceSync({
      ...options,
      fetchers: [fetcher('', 502)],
    });
    const second = await offline.sync();
    expect(second.stale).toBe(true);
    expect(second.index?.version).toBe(1);
  });

  it('merges concurrent sync calls into one network request', async () => {
    const net = vi.fn(async () => ({
      status: 200,
      text: JSON.stringify({ marketplace: 'crane', version: 7, updated_at: '', extensions: [] }),
    }));
    const sync = new MarketplaceSync({
      ...createOptions(),
      fetchers: [{ name: 'net', fetch: net }],
    });
    const [a, b] = await Promise.all([sync.sync(), sync.sync()]);
    expect(net).toHaveBeenCalledOnce();
    expect(a.index?.version).toBe(7);
    expect(b.index?.version).toBe(7);
  });

  it('uses the cloud state endpoint shape only through https first-party origins', async () => {
    const options = createOptions({ baseUrl: 'http://cloud.example.com' });
    const sync = new MarketplaceSync(options);
    const state = await sync.sync();
    // 非 https 的一方可信 origin 不放行，直接回退缓存（空索引）。
    expect(state.index).toBeNull();
  });
});
