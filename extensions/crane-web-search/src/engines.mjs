/**
 * 搜索引擎实现（零依赖，只用 Node 全局 fetch）。
 *
 * 默认走免费引擎：
 * - bing：`format=rss` 返回标准 RSS，结构稳定，是首选
 * - duckduckgo：html 端点，可能被反爬拦截（返回 202 + 异常页），只作备用
 * 可选付费引擎（需要 key，质量与稳定性更好）：
 * - brave：CRANE_BRAVE_API_KEY
 * - serper：CRANE_SERPER_API_KEY
 */

const DEFAULT_TIMEOUT_MS = 15000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

export class SearchError extends Error {
  constructor(message, { engine, status } = {}) {
    super(message);
    this.name = 'SearchError';
    this.engine = engine;
    this.status = status;
  }
}

function decodeEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&');
}

export function stripTags(html) {
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchText(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'user-agent': options.userAgent ?? USER_AGENT,
        accept: options.accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    const body = await response.text();
    return { status: response.status, ok: response.ok, body, finalUrl: response.url };
  } finally {
    clearTimeout(timer);
  }
}

/** 解析 Bing 的 RSS 输出。 */
export function parseBingRss(xml) {
  const results = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRe.exec(xml)) !== null) {
    const block = match[1];
    const pick = (tag) => {
      const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
      return m ? decodeEntities(m[1].trim()) : '';
    };
    const title = pick('title');
    const url = pick('link');
    if (!title || !url) continue;
    results.push({
      title,
      url,
      snippet: stripTags(pick('description')).slice(0, 300),
    });
  }
  return results;
}

/** 解析 DuckDuckGo 的 html 端点。 */
export function parseDuckDuckGoHtml(html) {
  const results = [];
  const linkRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippets = [...html.matchAll(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi)].map(
    (m) => stripTags(m[1])
  );
  let match;
  let index = 0;
  while ((match = linkRe.exec(html)) !== null) {
    const url = normalizeDuckDuckGoUrl(decodeEntities(match[1]));
    const title = stripTags(match[2]);
    if (!title || !url) continue;
    results.push({ title, url, snippet: snippets[index] ?? '' });
    index += 1;
  }
  return results;
}

function normalizeDuckDuckGoUrl(url) {
  try {
    const parsed = new URL(url, 'https://duckduckgo.com');
    const target = parsed.searchParams.get('uddg');
    if (target) return decodeURIComponent(target);
    if (parsed.protocol.startsWith('http')) return parsed.toString();
  } catch {
    /* 忽略坏链接 */
  }
  return '';
}

/** 判断响应是否被反爬拦截（DDG 的 202 异常页）。 */
export function looksBlocked(body) {
  return /anomaly|challenge|captcha|unusual traffic/i.test(body) && !/result__a/.test(body);
}

export async function searchBing(query, count) {
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss&count=${count}`;
  const response = await fetchText(url, { accept: 'application/rss+xml,application/xml;q=0.9,*/*;q=0.8' });
  if (!response.ok) {
    throw new SearchError(`Bing 返回 HTTP ${response.status}`, { engine: 'bing', status: response.status });
  }
  const results = parseBingRss(response.body);
  if (results.length === 0) {
    throw new SearchError('Bing 没有返回结果（可能被限流或查询为空）', { engine: 'bing' });
  }
  return results.slice(0, count);
}

export async function searchDuckDuckGo(query, count) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await fetchText(url);
  if (looksBlocked(response.body)) {
    throw new SearchError('DuckDuckGo 触发反爬校验，请换用 bing 或配置 API key', {
      engine: 'duckduckgo',
      status: response.status,
    });
  }
  const results = parseDuckDuckGoHtml(response.body);
  if (results.length === 0) {
    throw new SearchError('DuckDuckGo 没有解析到结果（页面结构可能已变）', { engine: 'duckduckgo' });
  }
  return results.slice(0, count);
}

export async function searchBrave(query, count, apiKey) {
  if (!apiKey) throw new SearchError('未配置 CRANE_BRAVE_API_KEY', { engine: 'brave' });
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: 'application/json', 'x-subscription-token': apiKey },
    });
    if (!response.ok) {
      throw new SearchError(`Brave 返回 HTTP ${response.status}`, { engine: 'brave', status: response.status });
    }
    const payload = await response.json();
    const items = payload?.web?.results ?? [];
    return items.slice(0, count).map((item) => ({
      title: item.title ?? '',
      url: item.url ?? '',
      snippet: stripTags(item.description ?? '').slice(0, 300),
    }));
  } finally {
    clearTimeout(timer);
  }
}

export async function searchSerper(query, count, apiKey) {
  if (!apiKey) throw new SearchError('未配置 CRANE_SERPER_API_KEY', { engine: 'serper' });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch('https://google.serper.dev/search', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({ q: query, num: count }),
    });
    if (!response.ok) {
      throw new SearchError(`Serper 返回 HTTP ${response.status}`, { engine: 'serper', status: response.status });
    }
    const payload = await response.json();
    const items = payload?.organic ?? [];
    return items.slice(0, count).map((item) => ({
      title: item.title ?? '',
      url: item.link ?? '',
      snippet: stripTags(item.snippet ?? '').slice(0, 300),
    }));
  } finally {
    clearTimeout(timer);
  }
}

export const ENGINES = ['bing', 'duckduckgo', 'brave', 'serper'];

/** 按配置解析要用的引擎顺序：显式指定 > 环境默认 > bing。 */
export function resolveEngineOrder(requested, env) {
  if (requested && requested !== 'auto') return [requested];
  const configured = env.CRANE_WEB_SEARCH_ENGINE?.trim();
  if (configured && configured !== 'auto') return [configured];
  return ['bing', 'duckduckgo'];
}

/** 统一入口：按顺序尝试，全失败时汇总原因。 */
export async function search(query, { count = 8, engine, env = process.env } = {}) {
  const order = resolveEngineOrder(engine, env);
  const failures = [];
  for (const name of order) {
    try {
      if (name === 'bing') return { engine: 'bing', results: await searchBing(query, count) };
      if (name === 'duckduckgo') return { engine: 'duckduckgo', results: await searchDuckDuckGo(query, count) };
      if (name === 'brave') {
        return { engine: 'brave', results: await searchBrave(query, count, env.CRANE_BRAVE_API_KEY) };
      }
      if (name === 'serper') {
        return { engine: 'serper', results: await searchSerper(query, count, env.CRANE_SERPER_API_KEY) };
      }
      failures.push(`${name}: 未知引擎`);
    } catch (error) {
      failures.push(`${name}: ${error.message}`);
    }
  }
  throw new SearchError(`搜索失败（${failures.join('；')}）`);
}
