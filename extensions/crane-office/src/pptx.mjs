/**
 * pptx 文本处理内核（零第三方依赖，复用 zip.mjs + textxml.mjs）。
 *
 * pptx 里文字在 `ppt/slides/slideN.xml`（段落 `<a:p>`、文本 `<a:t>`），
 * 备注在 `ppt/notesSlides/notesSlideN.xml`。只重写 `<a:t>`，保留版式、
 * 图片、图表、动画引用。
 */
import { readEntryText, readZip, writeZip } from './zip.mjs';
import {
  findParagraphs,
  findTextNodes,
  partText as partTextGeneric,
  replaceInXml,
} from './textxml.mjs';

const TAGS = { paragraphTag: 'a:p', textTag: 'a:t' };

export function isPptxBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 4 && buffer.readUInt32LE(0) === 0x04034b50;
}

export function openPptx(buffer) {
  if (!isPptxBuffer(buffer)) {
    throw new Error('不是 .pptx（zip）文件：旧版 .ppt 请先用 PowerPoint 另存为 .pptx');
  }
  const entries = readZip(buffer);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  if (!byName.has('ppt/presentation.xml')) throw new Error('缺少 ppt/presentation.xml，不是有效的 pptx');
  return { entries, byName };
}

export function entryText(pptx, name) {
  const entry = pptx.byName.get(name);
  return entry ? readEntryText(entry) : null;
}

/** 幻灯片部件按页序排列（slide1, slide2, ...；slide10 排在 slide9 之后）。 */
export function slideParts(pptx) {
  return pptx.entries
    .map((entry) => entry.name)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => slideNumber(a) - slideNumber(b));
}

export function notesParts(pptx) {
  return pptx.entries
    .map((entry) => entry.name)
    .filter((name) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name))
    .sort((a, b) => slideNumber(a) - slideNumber(b));
}

function slideNumber(name) {
  const match = /(\d+)\.xml$/.exec(name);
  return match ? Number(match[1]) : 0;
}

/** 幻灯片文本段落。 */
export function slideText(pptx, name) {
  const xml = entryText(pptx, name);
  if (xml === null) return '';
  return partTextGeneric(xml, TAGS.paragraphTag, TAGS.textTag);
}

/** 概况：页数、每页段落数与文本、备注、图片/图表数量。 */
export function inspectPptx(pptx) {
  const slides = [];
  for (const name of slideParts(pptx)) {
    const xml = entryText(pptx, name) ?? '';
    const paragraphs = findParagraphs(xml, TAGS.paragraphTag);
    const textNodes = findTextNodes(xml, TAGS.textTag).length;
    slides.push({
      index: slideNumber(name),
      part: name,
      paragraphs: paragraphs.length,
      runs: textNodes,
      hasPicture: /<p:pic\b/.test(xml),
      hasChart: /<c:chart\b|<p:graphicFrame\b[^>]*chart/.test(xml),
      hasTable: /<a:tbl\b/.test(xml),
      hasNotes: false,
      text: partTextGeneric(xml, TAGS.paragraphTag, TAGS.textTag).slice(0, 400),
    });
  }
  const notes = notesParts(pptx).length;
  // 备注与幻灯片的对应关系由 rels 决定，这里只给出数量与文本
  return {
    slideCount: slides.length,
    notesCount: notes,
    slides,
    hasSpeakerNotes: notes > 0,
  };
}

/** 读取全部文本（可按页过滤）。 */
export function readPptx(pptx, options = {}) {
  const only = options.slideIndex;
  const slides = [];
  for (const name of slideParts(pptx)) {
    const index = slideNumber(name);
    if (only && only !== index) continue;
    slides.push({ index, part: name, text: slideText(pptx, name) });
  }
  const notes = options.includeNotes
    ? notesParts(pptx).map((name) => ({ index: slideNumber(name), part: name, text: slideText(pptx, name) }))
    : [];
  return { slides, notes };
}

/**
 * 在 pptx 里做文本替换。
 * @param {{ find: string|RegExp, replace: string, scope?: 'slides'|'notes'|'all' }} options
 * @returns {{ modified: Map<string,string>, hits: number, perPart: {part:string,hits:number}[] }}
 */
export function replaceInPptxXml(pptx, options) {
  const scope = options.scope ?? 'all';
  const targets = [];
  if (scope === 'slides' || scope === 'all') targets.push(...slideParts(pptx));
  if (scope === 'notes' || scope === 'all') targets.push(...notesParts(pptx));

  const modified = new Map();
  const perPart = [];
  let hits = 0;
  for (const name of targets) {
    const xml = entryText(pptx, name);
    if (xml === null) continue;
    const result = replaceInXml(xml, { find: options.find, replace: options.replace, ...TAGS });
    if (result.hits > 0) modified.set(name, result.xml);
    hits += result.hits;
    perPart.push({ part: name, hits: result.hits });
  }
  return { modified, hits, perPart };
}

/** 写回 pptx。 */
export function savePptx(pptx, modified) {
  const files = pptx.entries.map((entry) => ({
    name: entry.name,
    text: modified.has(entry.name) ? modified.get(entry.name) : readEntryText(entry),
    time: entry.time,
    date: entry.date,
  }));
  return writeZip(files);
}

/** 概况（直接从文件路径读）。 */
export async function inspectPptxFile(filePath, fsModule) {
  const buffer = await fsModule.readFile(filePath);
  return inspectPptx(openPptx(buffer));
}
