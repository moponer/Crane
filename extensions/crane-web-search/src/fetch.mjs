/**
 * 网页抓取：把页面转成可读文本（近似 markdown），并做基本的 SSRF 防护。
 *
 * 只允许 http/https，且拒绝 localhost / 私有网段 / 链路本地地址——工具会被模型调用，
 * 不能让一次提示注入把请求打到内网。
 */
import { stripTags } from './engines.mjs';

const DEFAULT_TIMEOUT_MS = 20000;
const MAX_BYTES = 5 * 1024 * 1024;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

export class FetchError extends Error {
  constructor(message, { status } = {}) {
    super(message);
    this.name = 'FetchError';
    this.status = status;
  }
}

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^0\./,
  /^\[?::1\]?$/,
  /^\[?fc00:/i,
  /^\[?fe80:/i,
  /\.local$/i,
  /\.internal$/i,
];

/** 校验 URL 是否允许抓取；返回规范化后的 URL 字符串。 */
export function assertFetchable(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    throw new FetchError(`不是有效的 URL：${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new FetchError(`只允许 http/https，收到 ${parsed.protocol}`);
  }
  const host = parsed.hostname;
  if (PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(host))) {
    throw new FetchError(`拒绝访问内网/本机地址：${host}`);
  }
  return parsed.toString();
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

/** HTML → 近似 markdown 的纯文本。 */
export function htmlToText(html) {
  let text = String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ');

  text = text
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => `\n\n${'#'.repeat(Number(level))} ${stripTags(inner)}\n\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `\n- ${stripTags(inner)}`)
    .replace(/<\/(p|div|section|article|tr|table|ul|ol|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
      const label = stripTags(inner);
      const target = decodeEntities(href);
      if (!label) return '';
      return target.startsWith('http') ? `[${label}](${target})` : label;
    })
    .replace(/<[^>]+>/g, ' ');

  return decodeEntities(text)
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}

export function extractTitle(html) {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match ? decodeEntities(match[1]).replace(/\s+/g, ' ').trim() : '';
}

/**
 * 抓取网页并转文本。
 * @param {{ url: string, maxChars?: number, timeoutMs?: number }} options
 */
export async function fetchPage(options) {
  const url = assertFetchable(options.url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    if (!response.ok) {
      throw new FetchError(`抓取失败：HTTP ${response.status}`, { status: response.status });
    }
    const contentType = response.headers.get('content-type') ?? '';
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_BYTES) {
      throw new FetchError(`页面过大（${(buffer.byteLength / 1024 / 1024).toFixed(1)}MB > 5MB）`);
    }
    const body = new TextDecoder('utf-8').decode(buffer);
    const isHtml = /html|xml/i.test(contentType);
    const text = isHtml ? htmlToText(body) : body.trim();
    const maxChars = options.maxChars ?? 8000;
    const truncated = text.length > maxChars;
    return {
      url: response.url || url,
      title: isHtml ? extractTitle(body) : '',
      contentType,
      chars: text.length,
      truncated,
      text: truncated ? `${text.slice(0, maxChars)}\n\n…（已截断，共 ${text.length} 字符）` : text,
    };
  } catch (error) {
    if (error instanceof FetchError) throw error;
    if (error.name === 'AbortError') throw new FetchError(`抓取超时（${url}）`);
    throw new FetchError(`抓取失败：${error.message}`);
  } finally {
    clearTimeout(timer);
  }
}
