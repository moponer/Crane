/**
 * OOXML 文本替换内核（docx / pptx 共用）。
 *
 * 只重写 `<tag:t>` 的文本内容，其余 XML 原样保留，所以样式、图片、域代码、
 * 编号、关系都不会被破坏。跨 run 拆分的句子在「段落拼接后的文本」上匹配，
 * 再回填到各 run。
 */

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
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 文本节点 `<x:t ...>text</x:t>` 或 `<x:t/>` */
export function findTextNodes(xml, textTag) {
  const nodes = [];
  const openRe = new RegExp(`<${textTag}\\b([^>]*)>`, 'g');
  const closeTag = `</${textTag}>`;
  let match;
  while ((match = openRe.exec(xml)) !== null) {
    const attrs = match[1] ?? '';
    const start = match.index;
    const selfClosing = attrs.trimEnd().endsWith('/');
    if (selfClosing) {
      nodes.push({ start, end: openRe.lastIndex, selfClosing: true, open: match[0], inner: '', text: '' });
      continue;
    }
    const closeIdx = xml.indexOf(closeTag, openRe.lastIndex);
    if (closeIdx === -1) break;
    const inner = xml.slice(openRe.lastIndex, closeIdx);
    nodes.push({
      start,
      end: closeIdx + closeTag.length,
      selfClosing: false,
      open: match[0],
      inner,
      text: decodeXml(inner),
    });
    openRe.lastIndex = closeIdx + closeTag.length;
  }
  return nodes;
}

/**
 * 段落区间（只取最外层）。
 * 用 token 扫描而不是找第一个闭合标签：段落里可能嵌属性容器等以同前缀开头的标签。
 */
export function findParagraphs(xml, paragraphTag) {
  const spans = [];
  const re = new RegExp(`<${paragraphTag}(?=[\\s/>])([^>]*?)(\\/?)>|</${paragraphTag}>`, 'g');
  let depth = 0;
  let start = -1;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const isClose = match[0] === `</${paragraphTag}>`;
    if (isClose) {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0) spans.push({ start, end: re.lastIndex });
      continue;
    }
    if (match[2] === '/') continue;
    if (depth === 0) start = match.index;
    depth += 1;
  }
  return spans;
}

/**
 * 在 XML 里做文本替换。
 * @param {string} xml
 * @param {{ find: string|RegExp, replace: string, paragraphTag: string, textTag: string,
 *           skipWhen?: RegExp }} options
 *   skipWhen：段落 XML 命中该正则时跳过（docx 用它保护域代码段落）
 * @returns {{ xml: string, hits: number, skipped: number }}
 */
export function replaceInXml(xml, options) {
  const { find, replace, paragraphTag, textTag } = options;
  if (typeof find === 'string' && find.length === 0) throw new Error('find 不能为空');
  const global =
    typeof find === 'string'
      ? null
      : new RegExp(find.source, find.flags.includes('g') ? find.flags : `${find.flags}g`);

  let hits = 0;
  let skipped = 0;
  const paragraphs = findParagraphs(xml, paragraphTag);
  const nodesByParagraph = paragraphs.map((span) => findTextNodes(xml.slice(span.start, span.end), textTag));

  // 从后往前改，避免位移影响
  let out = xml;
  for (let p = paragraphs.length - 1; p >= 0; p -= 1) {
    const span = paragraphs[p];
    const nodes = nodesByParagraph[p];
    if (nodes.length === 0) continue;
    const paragraphXml = xml.slice(span.start, span.end);
    const shouldSkip = options.skipWhen ? options.skipWhen.test(paragraphXml) : false;

    const owner = [];
    const localIndex = [];
    for (let runIdx = 0; runIdx < nodes.length; runIdx += 1) {
      for (let k = 0; k < nodes[runIdx].text.length; k += 1) {
        owner.push(runIdx);
        localIndex.push(k);
      }
    }
    const concatenated = nodes.map((node) => node.text).join('');
    if (!concatenated) continue;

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

    const edits = nodes.map(() => ({ deletions: new Set(), insertions: new Map() }));
    let applied = 0;
    for (const match of matches) {
      if (shouldSkip) {
        skipped += 1;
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

    let newParagraph = '';
    let cursor = 0;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      newParagraph += paragraphXml.slice(cursor, node.start);
      const edit = edits[i];
      let text = '';
      for (let k = 0; k <= node.text.length; k += 1) {
        if (edit.insertions.has(k)) text += edit.insertions.get(k);
        if (k === node.text.length) break;
        if (edit.deletions.has(k)) continue;
        text += node.text[k];
      }
      const needPreserve = /^\s|\s$/.test(text) || text.includes('  ');
      if (node.selfClosing) {
        newParagraph +=
          text === ''
            ? node.open
            : `<${textTag} xml:space="preserve">${encodeXml(text)}</${textTag}>`;
      } else {
        const open =
          needPreserve && !/xml:space=/.test(node.open)
            ? node.open.replace(`<${textTag}`, `<${textTag} xml:space="preserve"`)
            : node.open;
        newParagraph += `${open}${encodeXml(text)}</${textTag}>`;
      }
      cursor = node.end;
    }
    newParagraph += paragraphXml.slice(cursor);
    out = out.slice(0, span.start) + newParagraph + out.slice(span.end);
  }

  return { xml: out, hits, skipped };
}

/** 段落文本（按段落换行）。 */
export function partText(xml, paragraphTag, textTag) {
  return findParagraphs(xml, paragraphTag)
    .map((span) => findTextNodes(xml.slice(span.start, span.end), textTag).map((n) => n.text).join(''))
    .join('\n');
}

/**
 * 用新文本替换某个 part 的全部文本：第一个文本节点写入，其余清空。
 * 保留 run 属性、图片、域。
 */
export function replacePartText(xml, text, textTag) {
  const nodes = findTextNodes(xml, textTag);
  if (nodes.length === 0) {
    throw new Error(`该部件没有任何 <${textTag}> 文本节点可写`);
  }
  let out = '';
  let cursor = 0;
  nodes.forEach((node, index) => {
    out += xml.slice(cursor, node.start);
    const value = index === 0 ? text : '';
    if (node.selfClosing) {
      out += value === '' ? node.open : `<${textTag} xml:space="preserve">${encodeXml(value)}</${textTag}>`;
    } else {
      const preserve = index === 0 && (/^\s|\s$/.test(value) || value === '');
      const open =
        preserve && !/xml:space=/.test(node.open)
          ? node.open.replace(`<${textTag}`, `<${textTag} xml:space="preserve"`)
          : node.open;
      out += `${open}${encodeXml(value)}</${textTag}>`;
    }
    cursor = node.end;
  });
  out += xml.slice(cursor);
  return out;
}
