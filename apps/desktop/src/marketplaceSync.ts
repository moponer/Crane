/**
 * 主进程市场同步服务：从 Crane 云端拉索引，缓存 last-good，
 * 并把「索引更新」「本机已装版本被下架」通过事件通知渲染层。
 *
 * 设计要点：
 * - 云端是唯一事实源；网络失败时用缓存渲染并标记 stale。
 * - revision（index.version）做廉价比对，未变化不重算。
 * - 下架对账需要知道本机装了什么：通过注入的 listInstalled 拿
 *   （name → 本机版本），与云端 revoked 求交集。
 * - 所有 IO 注入，便于单测。
 */

import path from 'node:path';
import {
  fetchMarketplaceText,
  type NamedFetcher,
} from './marketplaceFetch';
import type { MarketplaceIndex, MarketplaceRevokedVersion } from './types/marketplace';

export interface MarketplaceSyncOptions {
  /** 云端市场 base URL，例如 https://hermix.cssso.com；为空时同步停用。 */
  baseUrl: string;
  /** 缓存文件目录（last-good 索引与 revision）。 */
  cacheDir: string;
  fetchers: NamedFetcher[];
  readFile: (file: string) => Promise<string>;
  writeFile: (file: string, data: string) => Promise<void>;
  mkdir: (dir: string) => Promise<void>;
}

export type MarketplaceSyncEvent =
  | { type: 'updated'; index: MarketplaceIndex }
  | { type: 'revoked'; revoked: MarketplaceRevokedVersion[] };

export interface MarketplaceSyncState {
  index: MarketplaceIndex | null;
  /** 缓存是否来自上次成功拉取（当前网络失败）。 */
  stale: boolean;
}

const INDEX_CACHE_FILE = 'index.json';

export function indexCachePath(cacheDir: string): string {
  return path.join(cacheDir, INDEX_CACHE_FILE);
}

/** 本机已装版本命中下架清单的交集。 */
export function matchRevoked(
  installed: Array<{ name: string; version: string | null }>,
  revoked: MarketplaceRevokedVersion[]
): MarketplaceRevokedVersion[] {
  const byId = new Map(revoked.map(entry => [entry.id, entry.version]));
  const matched: MarketplaceRevokedVersion[] = [];
  for (const extension of installed) {
    const version = byId.get(extension.name);
    if (version === undefined) continue;
    // 手工安装反解不出版本时按已下架处理：宁多禁不少放行。
    if (extension.version === null || extension.version === version) {
      matched.push({ id: extension.name, version: extension.version ?? version });
    }
  }
  return matched;
}

export class MarketplaceSync {
  private inflight: Promise<MarketplaceSyncState> | undefined;

  constructor(private readonly options: MarketplaceSyncOptions) {}

  private cacheFile(): string {
    return indexCachePath(this.options.cacheDir);
  }

  private trustedOrigins(): string[] {
    try {
      const origin = new URL(this.options.baseUrl).origin;
      return origin.startsWith('https://') ? [origin] : [];
    } catch {
      return [];
    }
  }

  async loadCached(): Promise<MarketplaceSyncState> {
    try {
      const index = JSON.parse(await this.options.readFile(this.cacheFile())) as MarketplaceIndex;
      return { index, stale: false };
    } catch {
      return { index: null, stale: false };
    }
  }

  /**
   * 拉取最新索引并刷新缓存。并发调用合并为一次网络请求。
   * 网络失败时返回缓存并标记 stale，不抛错（调用方决定提示方式）。
   */
  async sync(): Promise<MarketplaceSyncState> {
    this.inflight ??= this.doSync().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async doSync(): Promise<MarketplaceSyncState> {
    const { baseUrl } = this.options;
    if (!baseUrl) return this.loadCached();
    const url = `${baseUrl.replace(/\/+$/, '')}/api/v1/marketplace/index`;
    const result = await fetchMarketplaceText(
      url,
      this.options.fetchers,
      15_000,
      this.trustedOrigins()
    );
    if (!result.ok || !result.body) {
      const cached = await this.loadCached();
      return { ...cached, stale: cached.index !== null };
    }
    let index: MarketplaceIndex;
    try {
      index = JSON.parse(result.body) as MarketplaceIndex;
    } catch {
      const cached = await this.loadCached();
      return { ...cached, stale: cached.index !== null };
    }
    const cached = await this.loadCached();
    if (!cached.index || cached.index.version !== index.version) {
      await this.options.mkdir(this.options.cacheDir);
      await this.options.writeFile(this.cacheFile(), JSON.stringify(index, null, 2));
    }
    return { index, stale: false };
  }
}

/** 拉取云端下架清单（原始列表；与本机已装的交集由调用方用 matchRevoked 计算）。 */
export async function fetchRevoked(
  baseUrl: string,
  fetchers: NamedFetcher[]
): Promise<MarketplaceRevokedVersion[]> {
  if (!baseUrl) return [];
  let origin: string;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    return [];
  }
  const url = `${baseUrl.replace(/\/+$/, '')}/api/v1/marketplace/state`;
  const result = await fetchMarketplaceText(url, fetchers, 8_000, [origin]);
  if (!result.ok || !result.body) return [];
  try {
    const state = JSON.parse(result.body) as { revoked?: MarketplaceRevokedVersion[] };
    return Array.isArray(state.revoked) ? state.revoked : [];
  } catch {
    return [];
  }
}
