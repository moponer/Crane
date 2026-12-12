/**
 * 市场索引拉取：渲染进程不直接访问公网主机，统一交给主进程。
 *
 * 原因：本机（以及部分用户环境）Chromium 网络栈拉不到第三方主机，
 * 而 Node 侧可以直连；反之在有代理的环境里 Chromium 的 net.fetch 才能走系统代理。
 * 所以这里做双通道兜底：先 net.fetch（吃系统代理），失败再退回 Node fetch（直连）。
 *
 * 市场事实源已迁到 Crane 云端，因此除静态白名单外，还允许调用方传入
 * 一个"第一方云端 origin"（来自设置或环境变量），不需要每次改白名单。
 */

export const MARKETPLACE_ALLOWED_HOSTS = new Set([
  'raw.githubusercontent.com',
  'github.com',
  'objects.githubusercontent.com',
  'gist.githubusercontent.com',
  'cdn.jsdelivr.net',
  'fastly.jsdelivr.net',
  'testingcf.jsdelivr.net',
  'raw.githack.com',
  'gitee.com',
]);

export interface MarketplaceFetchResult {
  ok: boolean;
  status: number;
  body?: string;
  error?: string;
}

export type MarketplaceTextFetcher = (
  url: string,
  signal: AbortSignal
) => Promise<{ status: number; text: string }>;

export interface NamedFetcher {
  name: string;
  fetch: MarketplaceTextFetcher;
}

/**
 * @param rawUrl 待拉取地址
 * @param trustedOrigins 额外允许的第一方 origin（`https://host[:port]`）
 */
export function isAllowedMarketplaceUrl(
  rawUrl: string,
  trustedOrigins: readonly string[] = []
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (MARKETPLACE_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) return true;
  return trustedOrigins.some((origin) => {
    try {
      const trusted = new URL(origin);
      return trusted.protocol === 'https:' && trusted.host === parsed.host;
    } catch {
      return false;
    }
  });
}

export async function fetchMarketplaceText(
  rawUrl: string,
  fetchers: NamedFetcher[],
  timeoutMs = 8000,
  trustedOrigins: readonly string[] = []
): Promise<MarketplaceFetchResult> {
  if (!isAllowedMarketplaceUrl(rawUrl, trustedOrigins)) {
    return { ok: false, status: 0, error: 'host not allowed' };
  }

  const failures: string[] = [];
  for (const fetcher of fetchers) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetcher.fetch(rawUrl, controller.signal);
      if (response.status >= 200 && response.status < 300) {
        return { ok: true, status: response.status, body: response.text };
      }
      failures.push(`${fetcher.name}: HTTP ${response.status}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${fetcher.name}: ${message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, status: 0, error: failures.join(' | ') };
}
