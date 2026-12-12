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

const WORD_NS_PREFIX = /^w:/;
export const DOCX_MAIN = 'word/document.xml';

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
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&');
}

export function encodeXml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** `<w:t ...>text</w:t>` 或 `<w:t/>`，返回 [{start, end, open, close, inner, text}] */
function findTextNodes(xml) {
  const nodes = [];
  const openRe = /<w:t\b([^>]*)>/g;
  let match;
  while ((match = openRe.exec(xml)) !== null) {
    const attrs = match[1] ?? '';
    const start = match.index;
    const selfClosing = attrs.trimEnd().endsWith('/');
    if (selfClosing) {
      nodes.push({
        start,
        end: openRe.lastIndex,
        selfClosing: true,
        open: match[0],
        inner: '',
        text: '',
      });
      continue;
    }
    const closeIdx = xml.indexOf('</w:t>', openRe.lastIndex);
    if (closeIdx === -1) break;
    const inner = xml.slice(openRe.lastIndex, closeIdx);
    nodes.push({
      start,
      end: closeIdx + '</w:t>'.length,
      selfClosing: false,
      open: match[0],
      inner,
      text: decodeXml(inner),
    });
    openRe.lastIndex = closeIdx + '</w:t>'.length;
  }
  return nodes;
}

/**
 * 段落区间 `<w:p>…</w:p>`（只取最外层 w:p）。
 *
 * 用 token 扫描而不是找第一个 `</w:p>`：段落里可能嵌 `<w:pPr>`（名字也以 `<w:p`
 * 开头）以及嵌套段落。`<w:p(?=[\s/>])` 的前瞻把 `<w:pPr>`、`<w:pStyle>` 排除掉。
 */
function findParagraphs(xml) {
  const spans = [];
  const re = /<w:p(?=[\s/>])([^>]*?)(\/?)>|<\/w:p>/g;
  let depth = 0;
  let start = -1;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const isClose = match[0] === '</w:p>';
    if (isClose) {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0) spans.push({ start, end: re.lastIndex });
      continue;
    }
    if (match[2] === '/') continue; // <w:p/>
    if (depth === 0) start = match.index;
    depth += 1;
  }
  return spans;
}

/**
 * 对一段 XML（一个 part 的全文）做文本替换。
 * @param {string} xml
 * @param {{ find: string|RegExp, replace: string, limit?: number }} options
 * @returns {{ xml: string, hits: number, skippedFields: number }}
 */
export function replaceInXml(xml, options) {
  const { find, replace } = options;
  if (typeof find === 'string' && find.length === 0) throw new Error('find 不能为空');
  const global = typeof find === 'string' ? null : new RegExp(find.source, find.flags.includes('g') ? find.flags : `${find.flags}g`);

  let hits = 0;
  let skippedFields = 0;
  const paragraphs = findParagraphs(xml);
  const nodesByParagraph = [];
  for (const span of paragraphs) {
    nodesByParagraph.push(findTextNodes(xml.slice(span.start, span.end)));
  }

  // 从后往前改，避免位移影响
  let out = xml;
  for (let p = paragraphs.length - 1; p >= 0; p -= 1) {
    const span = paragraphs[p];
    const nodes = nodesByParagraph[p];
    if (nodes.length === 0) continue;
    const paragraphXml = xml.slice(span.start, span.end);
    // 段落里如果有域代码，替换仍可进行（域不在 w:t 里），但跨域匹配不安全 → 记录
    const hasField = /<w:fldSimple\b|<w:instrText\b/.test(paragraphXml);

    const pieces = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const local = new Array(nodes[i].text.length).fill(i);
      pieces.push(...local);
    }
    const concatenated = nodes.map((n) => n.text).join('');
    if (!concatenated) continue;

    // 全局字符下标 → (run 序号, run 内偏移)
    const owner = [];
    const localIndex = [];
    for (let runIdx = 0; runIdx < nodes.length; runIdx += 1) {
      for (let k = 0; k < nodes[runIdx].text.length; k += 1) {
        owner.push(runIdx);
        localIndex.push(k);
      }
    }

    const matches = [];
    if (global) {
      global.lastIndex = 0;
      let m;
      while ((m = global.exec(concatenated)) !== null) {
        matches.push({ start: m.index, end: m.index + m[0].length });
        if (m[0].length === 0) global.lastIndex += 1;
      }
    } else {
      let from = 0;
      for (;;) {
        const idx = concatenated.indexOf(find, from);
        if (idx === -1) break;
        matches.push({ start: idx, end: idx + find.length });
        from = idx + find.length;
      }
    }
    if (matches.length === 0) continue;

    // 每个 run 的编辑指令
    const edits = nodes.map(() => ({ deletions: new Set(), insertions: new Map() }));
    let applied = 0;
    for (const match of matches) {
      if (hasField) {
        skippedFields += 1;
        continue;
      }
      if (match.end <= match.start) continue;
      edits[owner[match.start]].insertions.set(localIndex[match.start], replace);
      for (let i = match.start; i < match.end; i += 1) {
        edits[owner[i]].deletions.add(localIndex[i]);
      }
      applied += 1;
      hits += 1;
    }
    if (applied === 0) continue;

    // 重建每个 run 的文本
    const rebuilt = nodes.map((node, runIdx) => {
      const edit = edits[runIdx];
      let text = '';
      for (let i = 0; i <= node.text.length; i += 1) {
        if (edit.insertions.has(i)) text += edit.insertions.get(i);
        if (i === node.text.length) break;
        if (edit.deletions.has(i)) continue;
        text += node.text[i];
      }
      return text;
    });

    // 回填到段落 XML
    let newParagraph = '';
    let cursor = 0;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      newParagraph += paragraphXml.slice(cursor, node.start);
      const text = rebuilt[i];
      const needPreserve = /^\s|\s$/.test(text) || text.includes('  ');
      if (node.selfClosing) {
        newParagraph +=
          text === '' ? node.open : `<w:t xml:space="preserve">${encodeXml(text)}</w:t>`;
      } else {
        const open = needPreserve && !/xml:space=/.test(node.open)
          ? node.open.replace('<w:t', '<w:t xml:space="preserve"')
          : node.open;
        newParagraph += `${open}${encodeXml(text)}</w:t>`;
      }
      cursor = node.end;
    }
    newParagraph += paragraphXml.slice(cursor);

    const before = out.slice(0, span.start);
    const after = out.slice(span.end);
    out = before + newParagraph + after;
  }

  return { xml: out, hits, skippedFields };
}

/** part 的纯文本（段落之间换行）。 */
export function partText(xml) {
  const paragraphs = findParagraphs(xml).map((span) => {
    const nodes = findTextNodes(xml.slice(span.start, span.end));
    return nodes.map((n) => n.text).join('');
  });
  return paragraphs.join('\n');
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
