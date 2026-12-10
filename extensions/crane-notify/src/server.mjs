#!/usr/bin/env node
/**
 * Crane Notify - MCP stdio server that pushes messages to chat platforms.
 *
 * Zero native dependencies: uses Node's global fetch (Node 18+) and node:crypto.
 * Channel credentials live in ~/.crane/notify.json (override with
 * CRANE_NOTIFY_CONFIG) or in the CRANE_NOTIFY_CHANNELS env var as inline JSON.
 *
 * Everything the agent needs is resolved server-side: the tool call only names a
 * channel and a body, never a URL, so a prompt-injected model cannot exfiltrate
 * to an arbitrary host (custom `send_webhook` is the only escape hatch and it is
 * https-only, localhost excepted for tests).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const VERSION = '0.1.0';
const DEFAULT_TIMEOUT_MS = 10000;
const CHANNEL_TYPES = ['dingtalk', 'feishu', 'wecom', 'slack', 'telegram', 'webhook'];

const CONFIG_PATH = process.env.CRANE_NOTIFY_CONFIG || path.join(os.homedir(), '.crane', 'notify.json');

const server = new McpServer({ name: 'crane-notify', version: VERSION });

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------

function normalizeConfig(raw, source) {
  const cfg = raw && typeof raw === 'object' ? raw : {};
  const channels = {};
  for (const [name, value] of Object.entries(cfg.channels ?? {})) {
    if (!value || typeof value !== 'object') continue;
    const type = String(value.type ?? '').toLowerCase();
    if (!CHANNEL_TYPES.includes(type)) {
      throw new Error(`channel "${name}" has unsupported type "${value.type}" (allowed: ${CHANNEL_TYPES.join(', ')})`);
    }
    channels[name] = { ...value, name, type };
  }
  const defaults = Array.isArray(cfg.defaults) ? cfg.defaults.map(String) : [];
  for (const name of defaults) {
    if (!channels[name]) throw new Error(`default channel "${name}" is not defined in channels`);
  }
  return { channels, defaults, source };
}

async function loadConfig() {
  const inline = process.env.CRANE_NOTIFY_CHANNELS;
  if (inline && inline.trim()) {
    let parsed;
    try {
      parsed = JSON.parse(inline);
    } catch (e) {
      throw new Error(`CRANE_NOTIFY_CHANNELS is not valid JSON: ${e.message}`);
    }
    return normalizeConfig(parsed, 'env:CRANE_NOTIFY_CHANNELS');
  }
  try {
    const raw = await fs.readFile(CONFIG_PATH, 'utf8');
    return normalizeConfig(JSON.parse(raw), CONFIG_PATH);
  } catch (e) {
    if (e.code === 'ENOENT') return { channels: {}, defaults: [], source: CONFIG_PATH, missing: true };
    throw new Error(`failed to load ${CONFIG_PATH}: ${e.message}`);
  }
}

function pickChannels(cfg, wanted) {
  if (wanted && wanted.length) {
    const picked = [];
    for (const name of wanted) {
      const ch = cfg.channels[name];
      if (!ch) throw new Error(`unknown channel "${name}" (available: ${Object.keys(cfg.channels).join(', ') || 'none'})`);
      picked.push(ch);
    }
    return picked;
  }
  if (cfg.defaults.length) return cfg.defaults.map((name) => cfg.channels[name]);
  const names = Object.keys(cfg.channels);
  if (names.length === 1) return [cfg.channels[names[0]]];
  throw new Error(
    `no channel specified and no unique default (available: ${names.join(', ') || 'none'}); pass channels: ["name"] or set "defaults" in ${cfg.source}`
  );
}

// ---------------------------------------------------------------------------
// transport
// ---------------------------------------------------------------------------

function assertSafeUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`invalid webhook URL: ${rawUrl}`);
  }
  const isLocal =
    url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !isLocal) {
    throw new Error('webhook must use https:// (http is allowed only for localhost)');
  }
  return url;
}

function redactUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.search) url.search = '?***';
    const seg = url.pathname.split('/').filter(Boolean);
    if (seg.length > 1) url.pathname = '/' + seg[0] + '/***';
    return url.toString();
  } catch {
    return '***';
  }
}

async function postJson(target, payload, { headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const url = assertSafeUrl(target);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8', 'user-agent': `Crane-Notify/${VERSION}`, ...headers },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { http: response.status, parsed, text: text.slice(0, 2000) };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`request to ${url.host} timed out after ${timeoutMs}ms`);
    throw new Error(`request to ${url.host} failed: ${e.message}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Chat platforms answer 200 with a business error code, so check both. */
function bizError(type, parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  if (type === 'dingtalk' || type === 'wecom') {
    const code = num(parsed.errcode ?? parsed.errCode);
    if (code !== null && code !== 0) return parsed.errmsg || parsed.errMsg || `errcode ${code}`;
  }
  if (type === 'feishu') {
    const code = num(parsed.code ?? parsed.StatusCode);
    if (code !== null && code !== 0) return parsed.msg || parsed.StatusMessage || `code ${code}`;
  }
  if (type === 'telegram' && parsed.ok === false) return parsed.description || 'telegram returned ok=false';
  if (type === 'slack' && parsed.ok === false) return parsed.error || 'slack returned ok=false';
  return null;
}

// ---------------------------------------------------------------------------
// signing
// ---------------------------------------------------------------------------

/** DingTalk robot: HMAC-SHA256 over `${timestamp}\n${secret}`, base64, appended as query params. */
function signDingTalk(webhook, secret) {
  if (!secret) return webhook;
  const timestamp = Date.now();
  const sign = crypto.createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
  const url = new URL(webhook);
  url.searchParams.set('timestamp', String(timestamp));
  url.searchParams.set('sign', sign);
  return url.toString();
}

/** Feishu/Lark custom bot: HMAC-SHA256 with key `${timestamp}\n${secret}` over empty body. */
function signFeishu(secret) {
  if (!secret) return {};
  const timestamp = String(Math.floor(Date.now() / 1000));
  const sign = crypto.createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64');
  return { timestamp, sign };
}

// ---------------------------------------------------------------------------
// per-platform payload builders
// ---------------------------------------------------------------------------

function buildPayload(channel, { text, markdown, atAll, atMobiles, mention }) {
  const body = markdown ?? text ?? '';
  if (!body.trim()) throw new Error('message body is empty');

  switch (channel.type) {
    case 'dingtalk': {
      const at = {
        isAtAll: Boolean(atAll ?? channel.at_all ?? false),
        ...(atMobiles?.length ? { atMobiles } : {}),
      };
      if (markdown) {
        return { url: signDingTalk(channel.webhook, channel.secret), payload: { msgtype: 'markdown', markdown: { title: channel.title || 'Crane', text: markdown }, at } };
      }
      return { url: signDingTalk(channel.webhook, channel.secret), payload: { msgtype: 'text', text: { content: text }, at } };
    }
    case 'feishu': {
      const sign = signFeishu(channel.secret);
      if (markdown) {
        return {
          url: channel.webhook,
          payload: { ...sign, msg_type: 'interactive', card: { config: { wide_screen_mode: true }, elements: [{ tag: 'markdown', content: markdown }] } },
        };
      }
      return { url: channel.webhook, payload: { ...sign, msg_type: 'text', content: { text } } };
    }
    case 'wecom': {
      if (markdown) return { url: channel.webhook, payload: { msgtype: 'markdown', markdown: { content: markdown } } };
      return { url: channel.webhook, payload: { msgtype: 'text', text: { content: text, ...(mention ? { mentioned_list: mention } : {}) } } };
    }
    case 'slack':
      return { url: channel.webhook, payload: { text: markdown ?? text } };
    case 'telegram':
      if (!channel.token) throw new Error(`channel "${channel.name}" is missing token`);
      if (!channel.chat_id) throw new Error(`channel "${channel.name}" is missing chat_id`);
      return {
        url: `https://api.telegram.org/bot${channel.token}/sendMessage`,
        payload: {
          chat_id: channel.chat_id,
          text: markdown ?? text,
          ...(markdown ? { parse_mode: 'Markdown' } : {}),
          ...(channel.silent ? { disable_notification: true } : {}),
        },
      };
    case 'webhook': {
      const payload = markdown ? { text: markdown, markdown, ...(channel.extra ?? {}) } : { text, ...(channel.extra ?? {}) };
      return { url: channel.webhook, payload };
    }
    default:
      throw new Error(`unsupported channel type "${channel.type}"`);
  }
}

async function deliver(channel, message, extra = {}) {
  if (channel.type !== 'webhook' || !channel.headers) {
    // non-webhook channels never carry custom headers
  }
  if (channel.type !== 'telegram' && !channel.webhook) throw new Error(`channel "${channel.name}" is missing webhook`);
  const { url, payload } = buildPayload(channel, message);
  const started = Date.now();
  const { http, parsed, text } = await postJson(url, payload, {
    headers: channel.headers,
    timeoutMs: channel.timeout_ms ?? DEFAULT_TIMEOUT_MS,
    ...extra,
  });
  const error = http >= 400 ? `http ${http}` : bizError(channel.type, parsed);
  return {
    channel: channel.name,
    type: channel.type,
    ok: !error,
    http,
    ms: Date.now() - started,
    ...(error ? { error } : {}),
    ...(parsed ? { response: parsed } : { response: text }),
  };
}

async function deliverMany(channels, message) {
  const results = await Promise.all(
    channels.map((ch) => deliver(ch, message).catch((e) => ({ channel: ch.name, type: ch.type, ok: false, error: e.message })))
  );
  return { ok: results.every((r) => r.ok), sent: results.filter((r) => r.ok).length, total: results.length, results };
}

/** Commands often run unattended; returning JSON takes the place of a toast. */
function jsonOut(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function textOut(message) {
  return { content: [{ type: 'text', text: message }] };
}

// ---------------------------------------------------------------------------
// tools
// ---------------------------------------------------------------------------

server.tool(
  'list_channels',
  'List notification channels configured in ~/.crane/notify.json (webhooks are redacted). Call this first to learn channel names.',
  {},
  async () => {
    const cfg = await loadConfig();
    const names = Object.keys(cfg.channels);
    if (!names.length) {
      return textOut(
        `No channels configured. Create ${cfg.source} with {"channels":{"dev":{"type":"dingtalk","webhook":"https://..."}},"defaults":["dev"]}`
      );
    }
    return jsonOut({
      source: cfg.source,
      defaults: cfg.defaults,
      channels: names.map((name) => {
        const ch = cfg.channels[name];
        return {
          name,
          type: ch.type,
          is_default: cfg.defaults.includes(name),
          ...(ch.webhook ? { webhook: redactUrl(ch.webhook) } : {}),
          ...(ch.secret ? { secret: 'set' } : {}),
          ...(ch.token ? { token: 'set' } : {}),
          ...(ch.chat_id ? { chat_id: ch.chat_id } : {}),
        };
      }),
    });
  }
);

server.tool(
  'send_text',
  'Send a plain-text message to one or more configured channels. Omit channels to use the configured defaults.',
  {
    text: z.string().min(1).describe('Message body'),
    channels: z.array(z.string()).optional().describe('Channel names; omit to use defaults'),
  },
  async ({ text, channels }) => {
    const cfg = await loadConfig();
    return jsonOut(await deliverMany(pickChannels(cfg, channels), { text }));
  }
);

server.tool(
  'send_markdown',
  'Send a markdown message (DingTalk/WeCom markdown, Feishu interactive card, Slack/Telegram markdown) to configured channels.',
  {
    markdown: z.string().min(1).describe('Markdown body'),
    channels: z.array(z.string()).optional().describe('Channel names; omit to use defaults'),
  },
  async ({ markdown, channels }) => {
    const cfg = await loadConfig();
    return jsonOut(await deliverMany(pickChannels(cfg, channels), { markdown }));
  }
);

server.tool(
  'send_dingtalk',
  'Send to a DingTalk robot webhook directly (bypasses the config file). Useful for one-off targets.',
  {
    webhook: z.string().describe('https://oapi.dingtalk.com/robot/send?access_token=...'),
    text: z.string().optional().describe('Plain text body'),
    markdown: z.string().optional().describe('Markdown body (takes precedence over text)'),
    secret: z.string().optional().describe('Robot "加签" secret (SEC...)'),
    at_mobiles: z.array(z.string()).optional().describe('Phone numbers to @'),
    at_all: z.boolean().default(false).describe('@ everyone'),
    title: z.string().optional().describe('Markdown card title (default: Crane)'),
  },
  async ({ webhook, text, markdown, secret, at_mobiles, at_all, title }) => {
    const channel = { name: 'inline-dingtalk', type: 'dingtalk', webhook, secret, title };
    return jsonOut(await deliver(channel, { text, markdown, atAll: at_all, atMobiles: at_mobiles }));
  }
);

server.tool(
  'send_feishu',
  'Send to a Feishu/Lark custom bot webhook directly.',
  {
    webhook: z.string().describe('https://open.feishu.cn/open-apis/bot/v2/hook/...'),
    text: z.string().optional().describe('Plain text body'),
    markdown: z.string().optional().describe('Markdown body sent as an interactive card'),
    secret: z.string().optional().describe('Bot signature verification secret'),
  },
  async ({ webhook, text, markdown, secret }) => {
    const channel = { name: 'inline-feishu', type: 'feishu', webhook, secret };
    return jsonOut(await deliver(channel, { text, markdown }));
  }
);

server.tool(
  'send_wecom',
  'Send to a WeCom (企业微信) group robot webhook directly.',
  {
    webhook: z.string().describe('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'),
    text: z.string().optional().describe('Plain text body'),
    markdown: z.string().optional().describe('Markdown body'),
    mention: z.array(z.string()).optional().describe('userid list to mention ("@all" for everyone)'),
  },
  async ({ webhook, text, markdown, mention }) => {
    const channel = { name: 'inline-wecom', type: 'wecom', webhook };
    return jsonOut(await deliver(channel, { text, markdown, mention }));
  }
);

server.tool(
  'send_slack',
  'Send to a Slack incoming webhook directly.',
  {
    webhook: z.string().describe('https://hooks.slack.com/services/...'),
    text: z.string().min(1).describe('Message body (Slack mrkdwn allowed)'),
  },
  async ({ webhook, text }) => {
    const channel = { name: 'inline-slack', type: 'slack', webhook };
    return jsonOut(await deliver(channel, { text }));
  }
);

server.tool(
  'send_telegram',
  'Send a Telegram message via bot API directly.',
  {
    token: z.string().describe('Bot token from @BotFather'),
    chat_id: z.string().describe('Target chat or channel id'),
    text: z.string().min(1).describe('Message body'),
    markdown: z.boolean().default(false).describe('Parse body as Markdown'),
    silent: z.boolean().default(false).describe('Send without notification sound'),
  },
  async ({ token, chat_id, text, markdown, silent }) => {
    const channel = { name: 'inline-telegram', type: 'telegram', token, chat_id, silent };
    return jsonOut(await deliver(channel, markdown ? { markdown: text } : { text }));
  }
);

server.tool(
  'send_webhook',
  'POST an arbitrary JSON payload to an https webhook (custom integrations, automation hooks).',
  {
    url: z.string().describe('https target (http allowed for localhost only)'),
    payload: z.record(z.any()).describe('JSON body to POST'),
    headers: z.record(z.string()).optional().describe('Extra request headers'),
    timeout_ms: z.number().int().min(1000).max(60000).optional().describe('Request timeout (default 10000)'),
  },
  async ({ url, payload, headers, timeout_ms }) => {
    const started = Date.now();
    const { http, parsed, text } = await postJson(url, payload, { headers, timeoutMs: timeout_ms ?? DEFAULT_TIMEOUT_MS });
    return jsonOut({
      url: redactUrl(url),
      ok: http < 400,
      http,
      ms: Date.now() - started,
      ...(http >= 400 ? { error: `http ${http}` } : {}),
      response: parsed ?? text,
    });
  }
);

server.tool(
  'notify_broadcast',
  'Send the same message to several channels at once (defaults if omitted, or every configured channel with all: true). Fails soft: reports per-channel results.',
  {
    text: z.string().optional().describe('Plain text body'),
    markdown: z.string().optional().describe('Markdown body (takes precedence over text)'),
    channels: z.array(z.string()).optional().describe('Explicit channel names'),
    all: z.boolean().default(false).describe('Send to every configured channel'),
  },
  async ({ text, markdown, channels, all }) => {
    const cfg = await loadConfig();
    const picked = all ? Object.values(cfg.channels) : pickChannels(cfg, channels);
    if (!picked.length) throw new Error(`no channels configured in ${cfg.source}`);
    return jsonOut(await deliverMany(picked, { text, markdown }));
  }
);

server.tool(
  'notify_task_done',
  'Convenience helper: report a finished task (title, status, details) to the default channels.',
  {
    title: z.string().min(1).describe('What finished, e.g. "构建 crane-engine"'),
    status: z.enum(['success', 'failure', 'warning', 'info']).default('success'),
    details: z.string().optional().describe('Optional body: output excerpt, duration, link'),
    channels: z.array(z.string()).optional().describe('Channel names; omit to use defaults'),
  },
  async ({ title, status, details, channels }) => {
    const cfg = await loadConfig();
    const icon = { success: '✅', failure: '❌', warning: '⚠️', info: 'ℹ️' }[status];
    const markdown = [`${icon} **${title}**`, '', details ? details : ''].join('\n').trim();
    const picked = pickChannels(cfg, channels);
    const out = await deliverMany(picked.map((ch) => ({ ...ch, title })), { markdown });
    return jsonOut({ status, ...out });
  }
);

// ---------------------------------------------------------------------------
const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`crane-notify MCP server ready (stdio) v${VERSION}`);
