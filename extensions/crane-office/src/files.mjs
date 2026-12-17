/**
 * 文件级操作：读/写/备份/批量。与 MCP 工具层解耦，便于单独测试。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DOCX_MAIN,
  entryText,
  inspectDocx,
  openDocx,
  partText,
  readSections,
  replaceInXml,
  saveDocx,
} from './docx.mjs';

export async function readDocxFile(filePath) {
  const buffer = await fs.readFile(filePath);
  return openDocx(buffer);
}

/** 备份原文件：<file>.docx.bak（已存在则加时间戳，不覆盖旧备份）。 */
export async function backupFile(filePath) {
  const base = `${filePath}.bak`;
  let target = base;
  try {
    await fs.access(target);
    const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
    target = `${filePath}.${stamp}.bak`;
  } catch {
    // 不存在，直接用 .bak
  }
  await fs.copyFile(filePath, target);
  return target;
}

async function writeAtomic(filePath, buffer) {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, buffer);
  await fs.rename(tmp, filePath);
}

export { writeAtomic };

export const PART_SCOPES = ['body', 'headers', 'footers', 'all'];

/**
 * 在文档里做替换。
 * @param {{ filePath: string, find: string|RegExp, replace: string,
 *           scope?: 'body'|'headers'|'footers'|'all', dryRun?: boolean }} options
 */
export async function replaceInDocxFile(options) {
  const { filePath, find, replace } = options;
  const scope = options.scope ?? 'all';
  if (!PART_SCOPES.includes(scope)) throw new Error(`scope 必须是 ${PART_SCOPES.join(' / ')}`);

  const doc = await readDocxFile(filePath);
  const targets = [];
  if (scope === 'body' || scope === 'all') targets.push(DOCX_MAIN);
  if (scope === 'headers' || scope === 'all') {
    for (const name of doc.entries.map((e) => e.name)) {
      if (/^word\/header\d*\.xml$/.test(name)) targets.push(name);
    }
  }
  if (scope === 'footers' || scope === 'all') {
    for (const name of doc.entries.map((e) => e.name)) {
      if (/^word\/footer\d*\.xml$/.test(name)) targets.push(name);
    }
  }

  const modified = new Map();
  const perPart = [];
  let hits = 0;
  let skippedFields = 0;
  for (const name of targets) {
    const xml = entryText(doc, name);
    if (xml === null) continue;
    const result = replaceInXml(xml, { find, replace });
    hits += result.hits;
    skippedFields += result.skippedFields;
    if (result.hits > 0) modified.set(name, result.xml);
    perPart.push({ part: name, hits: result.hits, skippedFields: result.skippedFields });
  }

  let backup;
  if (hits > 0 && !options.dryRun) {
    backup = await backupFile(filePath);
    await writeAtomic(filePath, saveDocx(doc, modified));
  }

  return { file: filePath, hits, skippedFields, backedUp: backup, parts: perPart, written: hits > 0 && !options.dryRun };
}

/**
 * 设置/替换某 section 的页眉或页脚文本（保留原有 run 样式）。
 */
export async function setHeaderFooterText(options) {
  const { filePath, kind } = options;
  if (kind !== 'header' && kind !== 'footer') throw new Error('kind 必须是 header 或 footer');
  const type = options.type ?? 'default';
  const sectionIndex = options.sectionIndex ?? 0;
  const text = options.text ?? '';

  const doc = await readDocxFile(filePath);
  const { sections } = readSections(doc);
  const section = sections[sectionIndex];
  if (!section) throw new Error(`第 ${sectionIndex} 个 section 不存在（共 ${sections.length} 个）`);

  const ref = section.references.find((r) => r.kind === kind && r.type === type);
  if (!ref || !ref.part) {
    return {
      file: filePath,
      written: false,
      reason: `section ${sectionIndex} 没有 ${kind}(${type})：先在选择器里为该 section 创建部件`,
      available: section.references.map((r) => `${r.kind}:${r.type}`),
    };
  }
  const xml = entryText(doc, ref.part);
  if (xml === null) throw new Error(`找不到部件 ${ref.part}`);

  // 把整个部件的文本替换成新文本：第一段第一处写入，其余清空，保留样式与域/图片。
  const updated = replacePartText(xml, text);
  const modified = new Map([[ref.part, updated]]);
  const backup = options.dryRun ? undefined : await backupFile(filePath);
  if (!options.dryRun) await writeAtomic(filePath, saveDocx(doc, modified));

  return { file: filePath, written: !options.dryRun, part: ref.part, backup, text };
}

/**
 * 用 text 替换 part 里的文本节点内容：第一个非空文本节点写入 text，其余置空。
 * 保留所有 run 属性、图片、域代码。
 */
export function replacePartText(xml, text) {
  const nodes = [];
  const openRe = /<w:t\b([^>]*)>/g;
  let match;
  while ((match = openRe.exec(xml)) !== null) {
    const attrs = match[1] ?? '';
    if (attrs.trimEnd().endsWith('/')) {
      nodes.push({ start: match.index, end: openRe.lastIndex, selfClosing: true, open: match[0] });
      continue;
    }
    const closeIdx = xml.indexOf('</w:t>', openRe.lastIndex);
    if (closeIdx === -1) break;
    nodes.push({
      start: match.index,
      end: closeIdx + '</w:t>'.length,
      selfClosing: false,
      open: match[0],
    });
    openRe.lastIndex = closeIdx + '</w:t>'.length;
  }
  if (nodes.length === 0) {
    throw new Error('该部件没有任何文本节点可写；请在 Word 里先给该页眉加一段文字再重试');
  }
  let out = '';
  let cursor = 0;
  nodes.forEach((node, index) => {
    out += xml.slice(cursor, node.start);
    const value = index === 0 ? text : '';
    const preserve = index === 0 && (/^\s|\s$/.test(value) || value === '');
    if (node.selfClosing) {
      out +=
        value === ''
          ? node.open
          : `<w:t xml:space="preserve">${escapeXml(value)}</w:t>`;
    } else {
      const open =
        preserve && !/xml:space=/.test(node.open)
          ? node.open.replace('<w:t', '<w:t xml:space="preserve"')
          : node.open;
      out += `${open}${escapeXml(value)}</w:t>`;
    }
    cursor = node.end;
  });
  out += xml.slice(cursor);
  return out;
}

function escapeXml(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 批量：对目录下（可递归）所有 docx / xlsx / pptx 执行一次替换。 */
export async function replaceInDirectory(options) {
  const { directory, find, replace, dryRun } = options;
  const recursive = options.recursive ?? true;
  const scope = options.scope ?? 'all';
  const kinds = options.kinds ?? ['docx', 'xlsx', 'pptx'];
  const files = [];

  async function walk(dir, depth) {
    const items = await fs.readdir(dir, { withFileTypes: true });
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (recursive && depth < 12 && !item.name.startsWith('.') && item.name !== 'node_modules') {
          await walk(full, depth + 1);
        }
        continue;
      }
      if (/^~\$/.test(item.name)) continue; // Office 临时锁文件
      const isDocx = /\.docx$/i.test(item.name);
      const isXlsx = /\.xlsx$/i.test(item.name);
      const isPptx = /\.pptx$/i.test(item.name);
      if (
        (isDocx && kinds.includes('docx')) ||
        (isXlsx && kinds.includes('xlsx')) ||
        (isPptx && kinds.includes('pptx'))
      ) {
        files.push(full);
      }
    }
  }
  await walk(directory, 0);

  const results = [];
  for (const file of files) {
    try {
      if (/\.xlsx$/i.test(file)) {
        const { replaceInXlsx } = await import('./xlsx.mjs');
        const result = await replaceInXlsx({ filePath: file, find, replace, dryRun, onBackup: backupFile });
        results.push({
          file,
          kind: 'xlsx',
          ok: true,
          hits: result.hits,
          skippedFields: result.skippedFormulas,
          backedUp: result.backedUp,
        });
        continue;
      }
      if (/\.pptx$/i.test(file)) {
        const result = await replaceInPptxFile({ filePath: file, find, replace, dryRun });
        results.push({
          file,
          kind: 'pptx',
          ok: true,
          hits: result.hits,
          skippedFields: 0,
          backedUp: result.backedUp,
        });
        continue;
      }
      const result = await replaceInDocxFile({ filePath: file, find, replace, scope, dryRun });
      results.push({
        file,
        kind: 'docx',
        ok: true,
        hits: result.hits,
        skippedFields: result.skippedFields,
        backedUp: result.backedUp,
      });
    } catch (error) {
      results.push({ file, ok: false, error: error.message });
    }
  }
  const totalHits = results.reduce((sum, r) => sum + (r.ok ? r.hits : 0), 0);
  return { directory, files: results.length, totalHits, dryRun: Boolean(dryRun), results };
}

/** pptx 文件级替换（含备份与原子写）。 */
export async function replaceInPptxFile(options) {
  const { openPptx, replaceInPptxXml, savePptx } = await import('./pptx.mjs');
  const buffer = await fs.readFile(options.filePath);
  const pptx = openPptx(buffer);
  const result = replaceInPptxXml(pptx, { find: options.find, replace: options.replace, scope: options.scope });
  if (result.hits === 0 || options.dryRun) {
    return { file: options.filePath, hits: result.hits, parts: result.perPart, written: false };
  }
  const backup = await backupFile(options.filePath);
  await writeAtomic(options.filePath, savePptx(pptx, result.modified));
  return { file: options.filePath, hits: result.hits, parts: result.perPart, backedUp: backup, written: true };
}

/** 单文件概况 + 正文/页眉/页脚文本，供面板展示。 */
export async function describeDocx(filePath) {
  const doc = await readDocxFile(filePath);
  const info = inspectDocx(doc);
  const body = partText(entryText(doc, DOCX_MAIN) ?? '');
  const headers = info.parts.headers.map(({ name }) => ({
    part: name,
    text: partText(entryText(doc, name) ?? ''),
    hasImage: /<w:drawing\b|<w:pict\b/.test(entryText(doc, name) ?? ''),
    hasField: /<w:fldSimple\b|<w:instrText\b/.test(entryText(doc, name) ?? ''),
  }));
  const footers = info.parts.footers.map(({ name }) => ({
    part: name,
    text: partText(entryText(doc, name) ?? ''),
    hasImage: /<w:drawing\b|<w:pict\b/.test(entryText(doc, name) ?? ''),
    hasField: /<w:fldSimple\b|<w:instrText\b/.test(entryText(doc, name) ?? ''),
  }));
  return { file: filePath, ...info, body, headers, footers };
}

/**
 * 列出目录里的 Office / PDF 文件（面板用，不递归）。
 * kind 取值：docx / xlsx / pptx / pdf。按文件名排序，跳过临时锁文件与备份。
 */
export async function listOfficeFiles(directory, limit) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    if (/^~\$/.test(name) || /\.bak$/i.test(name) || /\.tmp-/i.test(name)) continue;
    const kind = /\.docx$/i.test(name)
      ? 'docx'
      : /\.xlsx$/i.test(name)
        ? 'xlsx'
        : /\.pptx$/i.test(name)
          ? 'pptx'
          : /\.pdf$/i.test(name)
            ? 'pdf'
            : null;
    if (!kind) continue;
    const full = path.join(directory, name);
    const info = await fs.stat(full).catch(() => null);
    if (!info) continue;
    files.push({ name, path: full, kind, size: info.size, mtime: info.mtime.toISOString() });
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return limit && files.length > limit ? files.slice(0, limit) : files;
}
