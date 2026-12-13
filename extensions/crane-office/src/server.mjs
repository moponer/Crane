#!/usr/bin/env node
/**
 * Crane Office — docx 批量处理 MCP 扩展（零依赖）。
 *
 * 设计要点：
 * - 只改 `<w:t>` 文本，保留样式/图片/页码域/编号；
 * - 写文件前自动 `.bak` 备份，先 dryRun 预览命中数；
 * - 面板（MCP App）走 `ui://crane-office/panel`，带 data-crane-titlebar。
 *
 * 文件访问边界：工具只接受显式路径，不做隐式全盘扫描；批量操作限定在给定目录内。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { inspectDocx, openDocx, outline, partText } from './docx.mjs';
import {
  describeDocx,
  PART_SCOPES,
  replaceInDirectory,
  replaceInDocxFile,
  setHeaderFooterText,
} from './files.mjs';

const VERSION = '0.1.0';
const PANEL_URI = 'ui://crane-office/panel';
const PANEL_PATH = fileURLToPath(new URL('../ui/index.html', import.meta.url));

const PANEL_ONLY = { ui: { visibility: ['app'] } };

const server = new McpServer({ name: 'crane-office', version: VERSION });

function text(value) {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
}

function fail(error) {
  return { content: [{ type: 'text', text: `错误：${error.message}` }], isError: true };
}

async function assertDocx(filePath) {
  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat || !stat.isFile()) throw new Error(`文件不存在：${filePath}`);
  if (/\.doc$/i.test(filePath)) throw new Error('不支持旧版 .doc，请先用 Word 另存为 .docx');
  if (!/\.docx$/i.test(filePath)) throw new Error('只支持 .docx 文件');
  if (stat.size === 0) throw new Error('文件为空');
  return stat;
}

// ---------------------------------------------------------------------------
// tools
// ---------------------------------------------------------------------------

server.registerTool(
  'docx_inspect',
  {
    title: '查看 docx 结构',
    description:
      '读取 docx 的段落数、表格数、section 数、各 section 的页眉/页脚类型（default/first/even）、是否含页码域、是否含图片。用于改之前先确认边界。',
    inputSchema: { file: z.string().describe('docx 绝对路径') },
  },
  async ({ file }) => {
    try {
      await assertDocx(file);
      const doc = openDocx(await fs.readFile(file));
      return text({ file, ...inspectDocx(doc) });
    } catch (error) {
      return fail(error);
    }
  }
);

server.registerTool(
  'docx_read_text',
  {
    title: '读取 docx 文本',
    description: '导出正文段落、各页眉与页脚的纯文本（带部件名标签），不做任何修改。',
    inputSchema: {
      file: z.string().describe('docx 绝对路径'),
      outlineOnly: z.boolean().optional().describe('只返回段落大纲（适合长文档）'),
    },
  },
  async ({ file, outlineOnly }) => {
    try {
      await assertDocx(file);
      if (outlineOnly) {
        const doc = openDocx(await fs.readFile(file));
        return text({ file, outline: outline(doc) });
      }
      return text(await describeDocx(file));
    } catch (error) {
      return fail(error);
    }
  }
);

server.registerTool(
  'docx_replace',
  {
    title: '替换 docx 文本',
    description:
      '在正文/页眉/页脚做字符串或正则替换（跨 run 安全，保留样式、图片、页码域）。默认 dryRun 只返回命中数，确认后再用 dryRun=false 写回（写前自动 .bak 备份）。',
    inputSchema: {
      file: z.string().describe('docx 绝对路径'),
      find: z.string().min(1).describe('要查找的文本（字面量）'),
      replace: z.string().describe('替换成的文本'),
      scope: z.enum(PART_SCOPES).optional().describe('body / headers / footers / all（默认 all）'),
      regex: z.boolean().optional().describe('把 find 当正则表达式（默认否）'),
      dryRun: z.boolean().optional().describe('只预览不写（默认 true）'),
    },
  },
  async ({ file, find, replace, scope, regex, dryRun }) => {
    try {
      await assertDocx(file);
      const pattern = regex ? new RegExp(find, 'g') : find;
      const result = await replaceInDocxFile({
        filePath: file,
        find: pattern,
        replace,
        scope: scope ?? 'all',
        dryRun: dryRun ?? true,
      });
      return text(result);
    } catch (error) {
      return fail(error);
    }
  }
);

server.registerTool(
  'docx_set_header_footer',
  {
    title: '设置页眉/页脚文本',
    description:
      '把某个 section 的指定页眉/页脚文本替换成新文本，保留原有字体样式、图片与页码域。kind=header/footer，type=default/first/even。',
    inputSchema: {
      file: z.string().describe('docx 绝对路径'),
      kind: z.enum(['header', 'footer']),
      type: z.enum(['default', 'first', 'even']).optional().describe('默认 default'),
      sectionIndex: z.number().int().min(0).optional().describe('第几个 section（默认 0）'),
      text: z.string().describe('新文本'),
      dryRun: z.boolean().optional(),
    },
  },
  async ({ file, kind, type, sectionIndex, text: value, dryRun }) => {
    try {
      await assertDocx(file);
      return text(
        await setHeaderFooterText({
          filePath: file,
          kind,
          type: type ?? 'default',
          sectionIndex: sectionIndex ?? 0,
          text: value,
          dryRun: dryRun ?? false,
        })
      );
    } catch (error) {
      return fail(error);
    }
  }
);

server.registerTool(
  'docx_batch',
  {
    title: '批量替换目录下的 docx',
    description:
      '对目录（可递归）里所有 .docx 执行同一次替换，返回每文件命中数与失败原因。默认 dryRun 只预览。每个被改文件都会生成 .bak 备份。',
    inputSchema: {
      directory: z.string().describe('目录绝对路径'),
      find: z.string().min(1),
      replace: z.string(),
      scope: z.enum(PART_SCOPES).optional(),
      regex: z.boolean().optional(),
      recursive: z.boolean().optional().describe('是否递归子目录（默认是）'),
      dryRun: z.boolean().optional().describe('默认 true'),
    },
  },
  async ({ directory, find, replace, scope, regex, recursive, dryRun }) => {
    try {
      const stat = await fs.stat(directory).catch(() => null);
      if (!stat || !stat.isDirectory()) throw new Error(`目录不存在：${directory}`);
      const result = await replaceInDirectory({
        directory,
        find: regex ? new RegExp(find, 'g') : find,
        replace,
        scope: scope ?? 'all',
        recursive: recursive ?? true,
        dryRun: dryRun ?? true,
      });
      return text(result);
    } catch (error) {
      return fail(error);
    }
  }
);

// 面板专用：给 UI 列出目录里的 docx（模型不可见）
server.registerTool(
  'docx_list_dir',
  {
    title: '列出目录中的 docx（面板用）',
    description: '面板用：列出目录里的 docx 文件与基本信息。',
    inputSchema: {
      directory: z.string(),
      limit: z.number().int().min(1).max(500).optional(),
    },
    annotations: PANEL_ONLY,
  },
  async ({ directory, limit }) => {
    try {
      const stat = await fs.stat(directory).catch(() => null);
      if (!stat || !stat.isDirectory()) throw new Error(`目录不存在：${directory}`);
      const entries = await fs.readdir(directory, { withFileTypes: true });
      const files = [];
      for (const entry of entries) {
        if (!entry.isFile() || !/\.docx$/i.test(entry.name) || /^~\$/.test(entry.name)) continue;
        const full = path.join(directory, entry.name);
        const info = await fs.stat(full);
        files.push({ name: entry.name, path: full, size: info.size, mtime: info.mtime.toISOString() });
        if (limit && files.length >= limit) break;
      }
      return text({ directory, count: files.length, files });
    } catch (error) {
      return fail(error);
    }
  }
);

// 面板专用：返回 docx 原始字节（base64），供面板内 docx-preview 真渲染。
server.registerTool(
  'docx_read_binary',
  {
    title: '读取 docx 原始字节（面板用）',
    description: '面板用：把 docx 以 base64 返回，用于前端渲染预览。',
    inputSchema: {
      file: z.string(),
      maxBytes: z.number().int().min(1).optional().describe('超过该大小拒绝（默认 20MB）'),
    },
    annotations: PANEL_ONLY,
  },
  async ({ file, maxBytes }) => {
    try {
      const stat = await assertDocx(file);
      const limit = maxBytes ?? 20 * 1024 * 1024;
      if (stat.size > limit) throw new Error(`文件过大（${stat.size} 字节 > ${limit}），不返回二进制`);
      const buffer = await fs.readFile(file);
      return text({ file, size: stat.size, base64: buffer.toString('base64') });
    } catch (error) {
      return fail(error);
    }
  }
);

// ---------------------------------------------------------------------------
// panel resource
// ---------------------------------------------------------------------------

server.registerResource(
  'crane-office-panel',
  PANEL_URI,
  {
    title: 'Office 文档批量处理',
    description: '选择目录、预览 docx、批量替换正文/页眉/页脚。',
    mimeType: 'text/html;profile=mcp-app',
  },
  async (uri) => {
    const html = await fs.readFile(PANEL_PATH, 'utf8');
    return { contents: [{ uri: uri.href, mimeType: 'text/html;profile=mcp-app', text: html }] };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
