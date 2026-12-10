/**
 * 市场索引拉取：渲染进程不直接访问公网主机，统一交给主进程。
 *
 * 原因：本机（以及部分用户环境）Chromium 网络栈拉不到 GitHub raw 等第三方主机，
 * 而 Node 侧可以直连；反之在有代理的环境里 Chromium 的 net.fetch 才能走系统代理。
 * 所以这里做双通道兜底：先 net.fetch（吃系统代理），失败再退回 Node fetch（直连）。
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

export function isAllowedMarketplaceUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  return MARKETPLACE_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase());
}

export async function fetchMarketplaceText(
  rawUrl: string,
  fetchers: NamedFetcher[],
  timeoutMs = 8000
): Promise<MarketplaceFetchResult> {
  if (!isAllowedMarketplaceUrl(rawUrl)) {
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
