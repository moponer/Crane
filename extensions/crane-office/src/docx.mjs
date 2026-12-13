/**
 * docx 文本操作内核（零依赖）。
 *
 * 设计原则：**字节级保守**。只重写 `<w:t>` 元素的文本内容，其余 XML 原样保留，
 * 因此样式、图片、域代码（页码/日期/TOC）、编号、关系都不会被破坏。
 *
 * 关键难点是 run 级拆分：Word 常把「上海RSQAS体系文件」拆进多个
 * `<w:r><w:t>上海RSQAS</w:t></w:r><w:r><w:t>体系文件</w:t></w:r>`。
 * 所以匹配在「段落拼接后的文本」上做，再把结果回填到各 run。
 */
import { readEntryText, readZip, writeZip } from './zip.mjs';
import {
  decodeXml as decodeXmlGeneric,
  encodeXml as encodeXmlGeneric,
  findParagraphs as findParagraphsGeneric,
  findTextNodes as findTextNodesGeneric,
  partText as partTextGeneric,
  replaceInXml as replaceInXmlGeneric,
} from './textxml.mjs';

const WORD_NS_PREFIX = /^w:/;
export const DOCX_MAIN = 'word/document.xml';
const DOCX_TAGS = { paragraphTag: 'w:p', textTag: 'w:t' };
// 段落内含域代码时不做替换（避免破坏页码/日期/TOC 等域）
const DOCX_SKIP_WHEN = /<w:fldSimple\b|<w:instrText\b/;

export function isDocxBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 4 && buffer.readUInt32LE(0) === 0x04034b50;
}

export function openDocx(buffer) {
  if (!isDocxBuffer(buffer)) {
    throw new Error('不是 .docx（zip）文件：旧版 .doc 请先用 Word 另存为 .docx');
  }
  const entries = readZip(buffer);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  if (!byName.has(DOCX_MAIN)) throw new Error('缺少 word/document.xml，不是有效的 docx');
  return { entries, byName };
}

/** 取出条目文本；不存在返回 null。 */
export function entryText(doc, name) {
  const entry = doc.byName.get(name);
  return entry ? readEntryText(entry) : null;
}

export function listParts(doc) {
  return {
    main: DOCX_MAIN,
    headers: doc.entries.map((e) => e.name).filter((n) => /^word\/header\d*\.xml$/.test(n)),
    footers: doc.entries.map((e) => e.name).filter((n) => /^word\/footer\d*\.xml$/.test(n)),
    media: doc.entries.map((e) => e.name).filter((n) => n.startsWith('word/media/')),
  };
}

/** 用修改后的文本重建 docx。modified: Map<entryName, text> */
export function saveDocx(doc, modified) {
  const files = doc.entries.map((entry) => {
    if (modified.has(entry.name)) {
      return { name: entry.name, text: modified.get(entry.name), time: entry.time, date: entry.date };
    }
    return { name: entry.name, text: readEntryText(entry), time: entry.time, date: entry.date };
  });
  // 新增文件（例如新建的 header 部件）
  for (const [name, text] of modified) {
    if (!doc.byName.has(name)) files.push({ name, text });
  }
  return writeZip(files);
}

// ---------------------------------------------------------------------------
// XML 文本节点
// ---------------------------------------------------------------------------


export function decodeXml(text) {
  return decodeXmlGeneric(text);
}

export function encodeXml(text) {
  return encodeXmlGeneric(text);
}

/** 段落内的文本节点（docx 用 w:t）。 */
function findTextNodes(xml) {
  return findTextNodesGeneric(xml, DOCX_TAGS.textTag);
}

/** 段落区间（docx 用 w:p）。 */
function findParagraphs(xml) {
  return findParagraphsGeneric(xml, DOCX_TAGS.paragraphTag);
}

/**
 * 对一部分 docx XML 做文本替换。
 * @param {string} xml
 * @param {{ find: string|RegExp, replace: string }} options
 * @returns {{ xml: string, hits: number, skippedFields: number }}
 */
export function replaceInXml(xml, options) {
  const result = replaceInXmlGeneric(xml, {
    ...options,
    ...DOCX_TAGS,
    skipWhen: DOCX_SKIP_WHEN,
  });
  return { xml: result.xml, hits: result.hits, skippedFields: result.skipped };
}

/** part 的纯文本（段落之间换行）。 */
export function partText(xml) {
  return partTextGeneric(xml, DOCX_TAGS.paragraphTag, DOCX_TAGS.textTag);
}

// ---------------------------------------------------------------------------
// sections / header-footer
// ---------------------------------------------------------------------------

/** 从 document.xml.rels 取关系：rId → target */
export function readRels(doc) {
  const xml = entryText(doc, 'word/_rels/document.xml.rels') ?? '';
  const map = new Map();
  const re = /<Relationship\b[^>]*>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
    const type = /\bType="([^"]+)"/.exec(m[0])?.[1] ?? '';
    if (id && target) map.set(id, { target, type });
  }
  return map;
}

/** 解析所有 section 的 header/footer 引用。 */
export function readSections(doc) {
  const main = entryText(doc, DOCX_MAIN) ?? '';
  const rels = readRels(doc);
  const sections = [];
  const re = /<w:sectPr\b[^>]*>([\s\S]*?)<\/w:sectPr>/g;
  let m;
  while ((m = re.exec(main)) !== null) {
    const body = m[1];
    const refs = [];
    const refRe = /<w:(header|footer)Reference\b([^>]*)\/?>/g;
    let r;
    while ((r = refRe.exec(body)) !== null) {
      const kind = r[1];
      const type = /\bw:type="([^"]+)"/.exec(r[2])?.[1] ?? 'default';
      const rid = /\br:id="([^"]+)"/.exec(r[2])?.[1];
      const target = rid ? rels.get(rid)?.target : undefined;
      refs.push({ kind, type, rid, part: target ? normalizePart(target) : undefined });
    }
    const titlePg = /<w:titlePg\b/.test(body);
    sections.push({ references: refs, titlePg, index: sections.length });
  }
  const settings = entryText(doc, 'word/settings.xml') ?? '';
  return { sections, evenAndOddHeaders: /<w:evenAndOddHeaders\b/.test(settings) };
}

function normalizePart(target) {
  const cleaned = target.replace(/^\/?word\//, '').replace(/^\//, '');
  return `word/${cleaned}`;
}

/** 文档概况。 */
export function inspectDocx(doc) {
  const main = entryText(doc, DOCX_MAIN) ?? '';
  const parts = listParts(doc);
  const { sections, evenAndOddHeaders } = readSections(doc);
  const paragraphs = findParagraphs(main).length;
  const hasFields = /<w:fldSimple\b|<w:instrText\b/.test(main);
  const tables = (main.match(/<w:tbl>/g) ?? []).length;
  const relationships = readRels(doc);
  let headerWithImage = false;
  for (const name of [...parts.headers, ...parts.footers]) {
    const xml = entryText(doc, name) ?? '';
    if (/<w:drawing\b|<w:pict\b/.test(xml)) headerWithImage = true;
  }
  return {
    paragraphs,
    tables,
    sections: sections.map((s) => ({
      index: s.index,
      titlePg: s.titlePg,
      references: s.references,
    })),
    evenAndOddHeaders,
    hasFields,
    mediaCount: parts.media.length,
    headerFooterHasImage: headerWithImage,
    parts: {
      headers: parts.headers.map((name) => ({ name, rid: findRidForPart(relationships, name) })),
      footers: parts.footers.map((name) => ({ name, rid: findRidForPart(relationships, name) })),
    },
  };
}

function findRidForPart(relationships, part) {
  for (const [rid, info] of relationships) {
    if (normalizePart(info.target) === part) return rid;
  }
  return undefined;
}

/** 常用半成品：段落文本（用于 UI 列表）。 */
export function outline(doc) {
  const main = entryText(doc, DOCX_MAIN) ?? '';
  return findParagraphs(main)
    .map((span) => partText(main.slice(span.start, span.end)).replace(/\n/g, ' '))
    .filter((text) => text.trim() !== '');
}
