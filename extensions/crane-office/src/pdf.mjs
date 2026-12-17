/**
 * pdf 非重排操作内核：抽取文本、合并、拆分、加水印、概况。
 *
 * PDF 是排版定稿格式，**不做正文重排**（改正文几乎必然破坏版式）。
 * 这里只做无损/低风险操作：
 * - 抽取文本（pdfjs-dist）
 * - 合并 / 拆分 / 加水印（pdf-lib，保留原有页面内容）
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

let fontkitPromise = null;
async function loadFontkit() {
  if (!fontkitPromise) {
    fontkitPromise = import('@pdf-lib/fontkit').then((mod) => mod.default ?? mod);
  }
  return fontkitPromise;
}

/** 可嵌入的中文字体候选（pdf-lib 不支持 .ttc，构建时直接过滤掉）。可用 CRANE_OFFICE_CJK_FONT 覆盖。 */
const CJK_FONT_CANDIDATES = [
  process.env.CRANE_OFFICE_CJK_FONT,
  'C:/Windows/Fonts/simhei.ttf',
  'C:/Windows/Fonts/simsun.ttf',
  'C:/Windows/Fonts/msyh.ttf',
  'C:/Windows/Fonts/simkai.ttf',
  'C:/Windows/Fonts/simfang.ttf',
  '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttf',
  '/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf',
  '/usr/share/fonts/truetype/wqy/wqy-microhei.ttf',
  '/Library/Fonts/Arial Unicode.ttf',
  '/System/Library/Fonts/STHeiti Light.ttf',
].filter((candidate) => candidate && !/\.ttc$/i.test(candidate));

const isWinAnsiSafe = (text) => /^[\u0000-\u00FF]*$/.test(text);

/** 为水印挑一个能编码该文字的字体。 */
async function pickWatermarkFont(doc, text) {
  if (isWinAnsiSafe(text)) {
    return doc.embedFont(StandardFonts.Helvetica);
  }
  const fontkit = await loadFontkit();
  doc.registerFontkit(fontkit);
  for (const candidate of CJK_FONT_CANDIDATES) {
    try {
      const bytes = await fs.readFile(candidate);
      return await doc.embedFont(bytes, { subset: true });
    } catch {
      /* 试下一个 */
    }
  }
  throw new Error(
    '水印含中文，但没有找到可嵌入的中文字体。' +
      '请设置 CRANE_OFFICE_CJK_FONT 指向一个 .ttf/.otf（不要用 .ttc），或改用英文水印。'
  );
}

let pdfjsPromise = null;
async function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  }
  return pdfjsPromise;
}

/** 把 pdfjs / pdf-lib 的底层错误转成用户能看懂的中文提示。 */
function normalizePdfError(error) {
  if (!(error instanceof Error)) return new Error(String(error));
  if (error.name === 'PasswordException') return new Error('PDF 已加密，需要密码才能打开');
  if (error.name === 'InvalidPDFException') return new Error('PDF 文件损坏或不是有效的 PDF');
  return error;
}

async function openPdfLib(filePath) {
  let bytes;
  try {
    bytes = await fs.readFile(filePath);
  } catch (error) {
    throw new Error(`无法读取 PDF：${error.message}`);
  }
  try {
    return await PDFDocument.load(bytes, { ignoreEncryption: true });
  } catch (error) {
    if (/encrypt/i.test(error.message)) throw new Error('PDF 已加密，无法处理');
    throw normalizePdfError(error);
  }
}

async function writeFileAtomic(filePath, bytes) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, bytes);
  await fs.rename(tmp, filePath);
}

async function openWithPdfjs(filePath) {
  const pdfjs = await loadPdfjs();
  let bytes;
  try {
    bytes = await fs.readFile(filePath);
  } catch (error) {
    throw new Error(`无法读取 PDF：${error.message}`);
  }
  const data = new Uint8Array(bytes);
  try {
    return await pdfjs.getDocument({
      data,
      useWorkerFetch: false,
      isEvalSupported: false,
      useSystemFonts: true,
    }).promise;
  } catch (error) {
    throw normalizePdfError(error);
  }
}

/** pdfjs 不同版本/构建的销毁方式不一致，统一兜底。 */
async function destroyPdfDoc(doc) {
  try {
    if (typeof doc?.destroy === 'function') await doc.destroy();
    else if (typeof doc?.cleanup === 'function') await doc.cleanup();
  } catch {
    /* 忽略销毁错误，不影响结果 */
  }
}

/** 概况：页数、页面尺寸、是否有可抽取文本、是否加密。 */
export async function inspectPdf(filePath) {
  const doc = await openWithPdfjs(filePath);
  try {
    const pages = [];
    let textChars = 0;
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale: 1 });
      let chars = 0;
      try {
        const content = await page.getTextContent();
        chars = content.items.reduce((sum, item) => sum + (typeof item.str === 'string' ? item.str.length : 0), 0);
      } catch {
        chars = 0;
      }
      textChars += chars;
      pages.push({
        index: i,
        width: Math.round(viewport.width),
        height: Math.round(viewport.height),
        landscape: viewport.width > viewport.height,
        textChars: chars,
      });
    }
    const meta = await doc.getMetadata().catch(() => null);
    return {
      file: filePath,
      pageCount: pages.length,
      pages,
      textChars,
      // 扫描件（几乎没有文字）需要 OCR，本扩展不做 OCR
      looksScanned: pages.length > 0 && textChars < pages.length * 5,
      title: meta?.info?.Title ?? null,
      author: meta?.info?.Author ?? null,
    };
  } finally {
    await destroyPdfDoc(doc);
  }
}

/**
 * 抽取文本。
 * @param {{ filePath: string, pages?: number[] }} options
 */
export async function extractPdfText(options) {
  const doc = await openWithPdfjs(options.filePath);
  const pageCount = doc.numPages;
  try {
    let wanted;
    if (options.pages && options.pages.length) {
      // 去掉越界页并去重，按请求顺序保留
      const seen = new Set();
      wanted = [];
      for (const raw of options.pages) {
        const index = Number(raw);
        if (!Number.isInteger(index) || index < 1 || index > pageCount || seen.has(index)) continue;
        seen.add(index);
        wanted.push(index);
      }
    } else {
      wanted = Array.from({ length: pageCount }, (_, i) => i + 1);
    }

    const result = [];
    for (const index of wanted) {
      const page = await doc.getPage(index);
      const content = await page.getTextContent();
      const lines = [];
      let current = '';
      let lastY = null;
      for (const item of content.items) {
        if (typeof item.str !== 'string') continue;
        const y = item.transform ? Math.round(item.transform[5]) : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) {
          if (current.trim()) lines.push(current.trim());
          current = '';
        }
        current += item.str;
        if (item.hasEOL) {
          if (current.trim()) lines.push(current.trim());
          current = '';
          lastY = null;
          continue;
        }
        lastY = y;
      }
      if (current.trim()) lines.push(current.trim());
      const text = lines.join('\n');
      result.push({ index, text, chars: text.replace(/\n/g, '').length });
    }
    return { file: options.filePath, pageCount, pages: result };
  } finally {
    await destroyPdfDoc(doc);
  }
}

/** 合并多个 pdf（按给定顺序）。 */
export async function mergePdfs(options) {
  const { inputs, output } = options;
  if (!Array.isArray(inputs) || inputs.length < 2) throw new Error('至少需要 2 个 pdf 才能合并');
  if (!output || !String(output).trim()) throw new Error('缺少输出路径 output');
  const merged = await PDFDocument.create();
  const summary = [];
  for (const input of inputs) {
    const source = await openPdfLib(input);
    const pages = await merged.copyPages(source, source.getPageIndices());
    for (const page of pages) merged.addPage(page);
    summary.push({ file: input, pages: source.getPageCount() });
  }
  if (!options.dryRun) {
    await writeFileAtomic(output, await merged.save());
  }
  return {
    output,
    totalPages: merged.getPageCount(),
    sources: summary,
    written: !options.dryRun,
  };
}

function sanitizePrefix(prefix) {
  return String(prefix).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'document';
}

/**
 * 拆分 pdf。
 * @param {{ filePath: string, outputDir: string, ranges?: string[]|number[][],
 *           everyPage?: boolean, prefix?: string, dryRun?: boolean }} options
 *   ranges 例：["1-3", "4-6"] 或 [[1,3],[4,6]]
 */
export async function splitPdf(options) {
  const { filePath, outputDir } = options;
  if (!outputDir || !String(outputDir).trim()) throw new Error('缺少输出目录 outputDir');
  const source = await openPdfLib(filePath);
  const total = source.getPageCount();
  const fallbackName = path.basename(filePath).replace(/\.pdf$/i, '');
  const baseName = sanitizePrefix(options.prefix || fallbackName);

  let groups;
  if (options.everyPage) {
    groups = Array.from({ length: total }, (_, i) => [i + 1, i + 1]);
  } else if (options.ranges && options.ranges.length) {
    groups = options.ranges.map((range) => {
      if (typeof range === 'string') {
        const trimmed = range.trim();
        // 兼容 "1-3,5" 这种一串写法
        if (trimmed.includes(',')) {
          throw new Error(`每个 range 只写一段页码范围：${range}`);
        }
        const match = /^(\d+)\s*(?:-\s*(\d+))?$/.exec(trimmed);
        if (!match) throw new Error(`页码范围格式错误：${range}（应为 1-3 或 5）`);
        const from = Number(match[1]);
        const to = match[2] ? Number(match[2]) : from;
        return [from, to];
      }
      if (Array.isArray(range) && range.length === 2) {
        return [Number(range[0]), Number(range[1])];
      }
      throw new Error('ranges 元素应为 "1-3" 或 [1,3]');
    });
  } else {
    throw new Error('需要 ranges 或 everyPage=true');
  }

  const seenTargets = new Set();
  const outputs = [];
  for (const [from, to] of groups) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > total) {
      throw new Error(`页码范围越界：${from}-${to}（该 pdf 共 ${total} 页）`);
    }
    const target = path.join(outputDir, `${baseName}-p${from}${to === from ? '' : `-${to}`}.pdf`);
    if (seenTargets.has(target)) throw new Error(`拆分范围重复，会覆盖同一输出文件：${from}-${to}`);
    seenTargets.add(target);
    const out = await PDFDocument.create();
    const indices = [];
    for (let i = from; i <= to; i += 1) indices.push(i - 1);
    const copied = await out.copyPages(source, indices);
    for (const page of copied) out.addPage(page);
    if (!options.dryRun) {
      await writeFileAtomic(target, await out.save());
    }
    outputs.push({ file: target, pages: `${from}-${to}`, pageCount: indices.length });
  }
  return { source: filePath, totalPages: total, outputs, written: !options.dryRun };
}

/**
 * 加文字水印。
 * @param {{ filePath: string, output?: string, text: string, opacity?: number,
 *           size?: number, rotation?: number, color?: [number,number,number], dryRun?: boolean }} options
 */
export async function watermarkPdf(options) {
  const { filePath } = options;
  const text = typeof options.text === 'string' ? options.text.trim() : '';
  if (!text) throw new Error('水印文字不能为空');
  const output = options.output || filePath;
  const doc = await openPdfLib(filePath);
  const font = await pickWatermarkFont(doc, text);
  const opacity = Math.min(Math.max(Number.isFinite(options.opacity) ? options.opacity : 0.18, 0.02), 1);
  const size = Math.min(Math.max(Number.isFinite(options.size) ? options.size : 48, 8), 200);
  const rotation = Math.min(Math.max(Number.isFinite(options.rotation) ? options.rotation : 35, -90), 90);
  const color = Array.isArray(options.color) && options.color.length === 3
    ? options.color.map((v) => Math.min(Math.max(Number(v) || 0, 0), 1))
    : [0.7, 0.7, 0.7];

  let stamped = 0;
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const textWidth = font.widthOfTextAtSize(text, size);
    // 居中：按旋转后包围盒估算，足够让水印落在中间
    const radians = (rotation * Math.PI) / 180;
    const dx = (textWidth / 2) * Math.cos(radians);
    const dy = (textWidth / 2) * Math.sin(radians);
    page.drawText(text, {
      x: Math.max(4, width / 2 - dx),
      y: Math.max(4, height / 2 - dy),
      size,
      font,
      color: rgb(color[0], color[1], color[2]),
      opacity,
      rotate: degrees(rotation),
    });
    stamped += 1;
  }

  if (!options.dryRun) await writeFileAtomic(output, await doc.save());
  return { file: filePath, output, pages: stamped, text, opacity, rotation, written: !options.dryRun };
}

/** 面板用：返回 pdf 原始字节（base64）。 */
export async function readPdfBinary(filePath, maxBytes = 25 * 1024 * 1024) {
  const stat = await fs.stat(filePath);
  if (stat.size > maxBytes) throw new Error(`文件过大（${stat.size} 字节），不返回二进制`);
  const buffer = await fs.readFile(filePath);
  return { file: filePath, size: stat.size, base64: buffer.toString('base64') };
}
