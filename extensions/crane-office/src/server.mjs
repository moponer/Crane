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
  backupFile,
  describeDocx,
  PART_SCOPES,
  replaceInDirectory,
  replaceInDocxFile,
  replaceInPptxFile,
  setHeaderFooterText,
} from './files.mjs';
import { inspectXlsx, readXlsx, replaceInXlsx, writeXlsxCells } from './xlsx.mjs';
import { inspectPptx, openPptx, readPptx } from './pptx.mjs';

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

async function assertXlsx(filePath) {
  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat || !stat.isFile()) throw new Error(`文件不存在：${filePath}`);
  if (/\.xls$/i.test(filePath)) throw new Error('不支持旧版 .xls，请先用 Excel 另存为 .xlsx');
  if (!/\.xlsx$/i.test(filePath)) throw new Error('只支持 .xlsx 文件');
  if (stat.size === 0) throw new Error('文件为空');
  return stat;
}

async function assertPptx(filePath) {
  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat || !stat.isFile()) throw new Error(`文件不存在：${filePath}`);
  if (/\.ppt$/i.test(filePath)) throw new Error('不支持旧版 .ppt，请先用 PowerPoint 另存为 .pptx');
  if (!/\.pptx$/i.test(filePath)) throw new Error('只支持 .pptx 文件');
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
    title: '批量替换目录下的 Office 文件',
    description:
      '对目录（可递归）里所有 .docx / .xlsx / .pptx 执行同一次替换，返回每文件命中数与失败原因。默认 dryRun 只预览。每个被改文件都会生成 .bak 备份。',
    inputSchema: {
      directory: z.string().describe('目录绝对路径'),
      find: z.string().min(1),
      replace: z.string(),
      scope: z.enum(PART_SCOPES).optional().describe('docx 替换范围（xlsx 忽略）'),
      kinds: z.array(z.enum(['docx', 'xlsx', 'pptx'])).optional().describe('只处理这些类型（默认全部）'),
      regex: z.boolean().optional(),
      recursive: z.boolean().optional().describe('是否递归子目录（默认是）'),
      dryRun: z.boolean().optional().describe('默认 true'),
    },
  },
  async ({ directory, find, replace, scope, kinds, regex, recursive, dryRun }) => {
    try {
      const stat = await fs.stat(directory).catch(() => null);
      if (!stat || !stat.isDirectory()) throw new Error(`目录不存在：${directory}`);
      const result = await replaceInDirectory({
        directory,
        find: regex ? new RegExp(find, 'g') : find,
        replace,
        scope: scope ?? 'all',
        kinds,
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
// xlsx tools
// ---------------------------------------------------------------------------

server.registerTool(
  'xlsx_inspect',
  {
    title: '查看 xlsx 结构',
    description: '列出工作表名称、行列数、公式数量与首行表头，用于改之前确认范围。',
    inputSchema: { file: z.string().describe('xlsx 绝对路径') },
  },
  async ({ file }) => {
    try {
      await assertXlsx(file);
      return text(await inspectXlsx(file));
    } catch (error) {
      return fail(error);
    }
  }
);

server.registerTool(
  'xlsx_read',
  {
    title: '读取 xlsx 单元格',
    description: '读取指定工作表（默认第一个）的单元格值，返回二维数组；公式单元格标记 f=true。',
    inputSchema: {
      file: z.string().describe('xlsx 绝对路径'),
      sheet: z.string().optional().describe('工作表名（默认第一个）'),
      fromRow: z.number().int().min(1).optional(),
      limit: z.number().int().min(1).max(2000).optional().describe('最多返回行数（默认 200）'),
    },
  },
  async ({ file, sheet, fromRow, limit }) => {
    try {
      await assertXlsx(file);
      return text(await readXlsx({ filePath: file, sheet, fromRow, limit }));
    } catch (error) {
      return fail(error);
    }
  }
);

server.registerTool(
  'xlsx_replace',
  {
    title: '替换 xlsx 单元格文本',
    description:
      '在工作表单元格里做字符串/正则替换，自动跳过公式单元格并报告跳过数；默认 dryRun 只返回命中数。',
    inputSchema: {
      file: z.string().describe('xlsx 绝对路径'),
      find: z.string().min(1),
      replace: z.string(),
      sheets: z.array(z.string()).optional().describe('只改这些工作表（默认全部）'),
      regex: z.boolean().optional(),
      matchWholeCell: z.boolean().optional().describe('整格精确匹配（默认包含即替换）'),
      dryRun: z.boolean().optional().describe('默认 true'),
    },
  },
  async ({ file, find, replace, sheets, regex, matchWholeCell, dryRun }) => {
    try {
      await assertXlsx(file);
      const result = await replaceInXlsx({
        filePath: file,
        find: regex ? new RegExp(find, 'g') : find,
        replace,
        sheets,
        matchWholeCell,
        dryRun: dryRun ?? true,
        onBackup: backupFile,
      });
      return text(result);
    } catch (error) {
      return fail(error);
    }
  }
);

server.registerTool(
  'xlsx_write_cells',
  {
    title: '写入 xlsx 单元格',
    description: '按地址或行列写入单元格值；拒绝覆盖公式单元格。写入前自动备份。',
    inputSchema: {
      file: z.string().describe('xlsx 绝对路径'),
      sheet: z.string().optional(),
      cells: z
        .array(
          z.object({
            address: z.string().optional().describe('如 B2'),
            row: z.number().int().min(1).optional(),
            col: z.number().int().min(1).optional(),
            value: z.union([z.string(), z.number(), z.null()]),
          })
        )
        .min(1),
      dryRun: z.boolean().optional(),
    },
  },
  async ({ file, sheet, cells, dryRun }) => {
    try {
      await assertXlsx(file);
      return text(
        await writeXlsxCells({ filePath: file, sheet, cells, dryRun: dryRun ?? false, onBackup: backupFile })
      );
    } catch (error) {
      return fail(error);
    }
  }
);

// ---------------------------------------------------------------------------
// pptx tools
// ---------------------------------------------------------------------------

server.registerTool(
  'pptx_inspect',
  {
    title: '查看 pptx 结构',
    description: '列出每页段落数、文本片段数、是否含图片/表格/图表，以及演讲者备注数量。',
    inputSchema: { file: z.string().describe('pptx 绝对路径') },
  },
  async ({ file }) => {
    try {
      await assertPptx(file);
      const pptx = openPptx(await fs.readFile(file));
      return text({ file, ...inspectPptx(pptx) });
    } catch (error) {
      return fail(error);
    }
  }
);

server.registerTool(
  'pptx_read',
  {
    title: '读取 pptx 文本',
    description: '导出每页（可选某页）的文本与演讲者备注，不做任何修改。',
    inputSchema: {
      file: z.string().describe('pptx 绝对路径'),
      slideIndex: z.number().int().min(1).optional().describe('只看某页（从 1 开始）'),
      includeNotes: z.boolean().optional().describe('是否包含演讲者备注（默认是）'),
    },
  },
  async ({ file, slideIndex, includeNotes }) => {
    try {
      await assertPptx(file);
      const pptx = openPptx(await fs.readFile(file));
      return text({
        file,
        ...readPptx(pptx, { slideIndex, includeNotes: includeNotes ?? true }),
      });
    } catch (error) {
      return fail(error);
    }
  }
);

server.registerTool(
  'pptx_replace',
  {
    title: '替换 pptx 文本',
    description:
      '替换幻灯片 / 演讲者备注里的文本（跨 run 安全，保留版式、图片、表格、图表）。默认 dryRun 只返回命中数；写入前自动备份。',
    inputSchema: {
      file: z.string().describe('pptx 绝对路径'),
      find: z.string().min(1),
      replace: z.string(),
      scope: z.enum(['slides', 'notes', 'all']).optional().describe('默认 all'),
      regex: z.boolean().optional(),
      dryRun: z.boolean().optional().describe('默认 true'),
    },
  },
  async ({ file, find, replace, scope, regex, dryRun }) => {
    try {
      await assertPptx(file);
      const result = await replaceInPptxFile({
        filePath: file,
        find: regex ? new RegExp(find, 'g') : find,
        replace,
        scope,
        dryRun: dryRun ?? true,
      });
      return text(result);
    } catch (error) {
      return fail(error);
    }
  }
);

// 面板专用：列出目录里的 docx 与 xlsx（模型不可见）
server.registerTool(
  'office_list_dir',
  {
    title: '列出目录中的 Office 文件（面板用）',
    description: '面板用：列出目录里的 docx / xlsx 与基本信息。',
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
        if (!entry.isFile() || /^~\$/.test(entry.name)) continue;
        const isDocx = /\.docx$/i.test(entry.name);
        const isXlsx = /\.xlsx$/i.test(entry.name);
        const isPptx = /\.pptx$/i.test(entry.name);
        if (!isDocx && !isXlsx && !isPptx) continue;
        const full = path.join(directory, entry.name);
        const info = await fs.stat(full);
        files.push({
          name: entry.name,
          path: full,
          kind: isDocx ? 'docx' : isXlsx ? 'xlsx' : 'pptx',
          size: info.size,
          mtime: info.mtime.toISOString(),
        });
        if (limit && files.length >= limit) break;
      }
      return text({ directory, count: files.length, files });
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
