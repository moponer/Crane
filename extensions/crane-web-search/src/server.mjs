#!/usr/bin/env node
/**
 * Crane Web Search — 联网搜索与抓取（MCP stdio，零依赖）。
 *
 * 默认免费引擎：Bing（RSS，稳定）→ DuckDuckGo（html，可能被反爬）。
 * 可选付费引擎：Brave / Serper，配置对应 API key 后质量与稳定性更好。
 *
 * 安全：web_fetch 只允许 http/https，拒绝内网与本机地址（防提示注入打内网）。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { ENGINES, search } from './engines.mjs';
import { fetchPage } from './fetch.mjs';

const VERSION = '0.1.0';
const PANEL_URI = 'ui://crane-web-search/panel';
const PANEL_PATH = fileURLToPath(new URL('../ui/index.html', import.meta.url));
const PANEL_ONLY = { ui: { visibility: ['app'] } };

const server = new McpServer({ name: 'crane-web-search', version: VERSION });

function text(value) {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
  };
}

function fail(error) {
  return { content: [{ type: 'text', text: `错误：${error.message}` }], isError: true };
}

function engineAvailability() {
  return ENGINES.map((name) => {
    const needsKey = name === 'brave' || name === 'serper';
    const key =
      name === 'brave' ? process.env.CRANE_BRAVE_API_KEY : name === 'serper' ? process.env.CRANE_SERPER_API_KEY : undefined;
    return {
      name,
      free: !needsKey,
      available: needsKey ? Boolean(key) : true,
      note: needsKey ? (key ? '已配置 key' : '需要 API key') : '免费，无需 key',
    };
  });
}

server.registerTool(
  'web_search',
  {
    title: '联网搜索',
    description:
      '搜索网页并返回标题、链接与摘要。默认用免费引擎（bing，失败回退 duckduckgo）；配置 CRANE_BRAVE_API_KEY / CRANE_SERPER_API_KEY 后可用付费引擎。',
    inputSchema: {
      query: z.string().min(1).describe('搜索关键词'),
      count: z.number().int().min(1).max(20).optional().describe('返回条数（默认 8）'),
      engine: z.enum(['auto', ...ENGINES]).optional().describe('指定引擎（默认 auto）'),
    },
  },
  async ({ query, count, engine }) => {
    try {
      const result = await search(query, { count: count ?? 8, engine: engine ?? 'auto' });
      return text({ query, engine: result.engine, count: result.results.length, results: result.results });
    } catch (error) {
      return fail(error);
    }
  }
);

server.registerTool(
  'web_fetch',
  {
    title: '抓取网页正文',
    description:
      '抓取一个网页并转成可读文本（近似 markdown）。只允许 http/https，拒绝内网与本机地址。',
    inputSchema: {
      url: z.string().min(1).describe('要抓取的 URL'),
      maxChars: z.number().int().min(500).max(50000).optional().describe('最多返回字符数（默认 8000）'),
    },
  },
  async ({ url, maxChars }) => {
    try {
      return text(await fetchPage({ url, maxChars }));
    } catch (error) {
      return fail(error);
    }
  }
);

server.registerTool(
  'web_search_engines',
  {
    title: '查看可用搜索引擎',
    description: '列出支持的搜索引擎、是否免费、是否已配置 API key。',
    inputSchema: {},
  },
  async () => text({ engines: engineAvailability(), defaultOrder: ['bing', 'duckduckgo'] })
);

// 面板专用：连通性测试（模型不可见）
server.registerTool(
  'web_search_test',
  {
    title: '测试搜索引擎（面板用）',
    description: '面板用：用一个固定查询测试指定引擎是否可用。',
    inputSchema: { engine: z.enum(ENGINES) },
    annotations: PANEL_ONLY,
  },
  async ({ engine }) => {
    try {
      const started = Date.now();
      const result = await search('crane desktop', { count: 3, engine });
      return text({
        engine,
        ok: true,
        ms: Date.now() - started,
        sample: result.results[0]?.title ?? '',
        count: result.results.length,
      });
    } catch (error) {
      return text({ engine, ok: false, message: error.message });
    }
  }
);

server.registerResource(
  'crane-web-search-panel',
  PANEL_URI,
  {
    title: '联网搜索',
    description: '搜索网页、抓取正文、切换引擎。',
    mimeType: 'text/html;profile=mcp-app',
  },
  async (uri) => {
    const html = await fs.readFile(PANEL_PATH, 'utf8');
    return { contents: [{ uri: uri.href, mimeType: 'text/html;profile=mcp-app', text: html }] };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
