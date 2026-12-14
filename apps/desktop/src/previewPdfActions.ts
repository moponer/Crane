/**
 * 右侧栏预览的 PDF 动作（主进程执行）。
 *
 * 只做非重排操作：加水印 / 拆分 / 合并。原文件永不覆盖：
 * 加水印输出到同目录 `<name>-watermark.pdf`，拆分/合并由对话框选目标。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { dialog, type BrowserWindow } from 'electron';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

export type PdfActionRequest =
  | { action: 'watermark'; filePath: string; text: string; opacity?: number; size?: number }
  | { action: 'split'; filePath: string; everyPage?: boolean; ranges?: string[] }
  | { action: 'merge'; filePath: string };

export interface PdfActionResult {
  ok: boolean;
  message: string;
  outputs?: string[];
}

const CJK_FONT_CANDIDATES = [
  process.env.CRANE_OFFICE_CJK_FONT,
  'C:/Windows/Fonts/simhei.ttf',
  'C:/Windows/Fonts/simsun.ttf',
  'C:/Windows/Fonts/msyh.ttf',
  '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttf',
  '/System/Library/Fonts/Supplemental/Songti.ttc',
].filter((value): value is string => Boolean(value));

// The range is intentional: we only accept characters WinAnsi can encode.
// eslint-disable-next-line no-control-regex
const isWinAnsiSafe = (text: string) => /^[\u0000-\u00FF]*$/.test(text);

/**
 * 读成普通 Uint8Array 再交给 pdf-lib。
 *
 * 直接用 Buffer 在本机 Node 里没问题，但 Buffer 与全局 Uint8Array 可能不同源
 * （不同 realm / 打包 polyfill），pdf-lib 的 `instanceof Uint8Array` 校验会拒绝。
 * 复制成同源视图最稳。
 */
async function readPdfBytes(filePath: string): Promise<Uint8Array> {
  const buffer = await fs.readFile(filePath);
  return new Uint8Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
}

async function pickFont(doc: PDFDocument, text: string) {
  if (isWinAnsiSafe(text)) return doc.embedFont(StandardFonts.Helvetica);
  const fontkit = (await import('@pdf-lib/fontkit')).default;
  doc.registerFontkit(fontkit);
  for (const candidate of CJK_FONT_CANDIDATES) {
    try {
      const bytes = await fs.readFile(candidate);
      return await doc.embedFont(bytes, { subset: true });
    } catch {
      /* 试下一个 */
    }
  }
  throw new Error('水印含中文但找不到可嵌入的中文 .ttf 字体；可设置 CRANE_OFFICE_CJK_FONT 或改用英文');
}

async function watermark(request: Extract<PdfActionRequest, { action: 'watermark' }>): Promise<PdfActionResult> {
  const text = request.text?.trim();
  if (!text) return { ok: false, message: '水印文字不能为空' };
  const doc = await PDFDocument.load(await readPdfBytes(request.filePath), { ignoreEncryption: true });
  const font = await pickFont(doc, text);
  const opacity = Math.min(Math.max(request.opacity ?? 0.18, 0.02), 1);
  const size = Math.min(Math.max(request.size ?? 48, 8), 200);

  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const textWidth = font.widthOfTextAtSize(text, size);
    const radians = (35 * Math.PI) / 180;
    page.drawText(text, {
      x: Math.max(4, width / 2 - (textWidth / 2) * Math.cos(radians)),
      y: Math.max(4, height / 2 - (textWidth / 2) * Math.sin(radians)),
      size,
      font,
      color: rgb(0.7, 0.7, 0.7),
      opacity,
      rotate: degrees(35),
    });
  }

  const dir = path.dirname(request.filePath);
  const base = path.basename(request.filePath, path.extname(request.filePath));
  const output = path.join(dir, `${base}-watermark.pdf`);
  await fs.writeFile(output, await doc.save());
  return { ok: true, message: `已生成 ${path.basename(output)}`, outputs: [output] };
}

function parseRanges(ranges: string[], total: number): Array<[number, number]> {
  return ranges.map((range) => {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(range);
    if (!match) throw new Error(`页码范围格式错误：${range}`);
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    if (from < 1 || to < from || to > total) throw new Error(`页码范围越界：${range}（共 ${total} 页）`);
    return [from, to] as [number, number];
  });
}

async function split(
  request: Extract<PdfActionRequest, { action: 'split' }>,
  window: BrowserWindow | null
): Promise<PdfActionResult> {
  const source = await PDFDocument.load(await readPdfBytes(request.filePath), { ignoreEncryption: true });
  const total = source.getPageCount();

  let groups: Array<[number, number]>;
  if (request.everyPage) {
    groups = Array.from({ length: total }, (_, i) => [i + 1, i + 1] as [number, number]);
  } else if (request.ranges && request.ranges.length) {
    groups = parseRanges(request.ranges, total);
  } else {
    return { ok: false, message: '请选择「每页拆分」或填写页码范围' };
  }

  const picked = window
    ? await dialog.showOpenDialog(window, {
        title: '选择拆分输出目录',
        properties: ['openDirectory', 'createDirectory'],
      })
    : { canceled: true, filePaths: [] as string[] };
  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: false, message: '已取消' };
  }
  const outputDir = picked.filePaths[0];
  const baseName = path.basename(request.filePath, path.extname(request.filePath));
  // 对话框允许「新建文件夹」，但用户也可能直接填一个不存在的路径，先补齐目录
  await fs.mkdir(outputDir, { recursive: true });

  const outputs: string[] = [];
  for (const [from, to] of groups) {
    const out = await PDFDocument.create();
    const indices: number[] = [];
    for (let i = from; i <= to; i += 1) indices.push(i - 1);
    const copied = await out.copyPages(source, indices);
    for (const page of copied) out.addPage(page);
    const target = path.join(outputDir, `${baseName}-p${from}${to === from ? '' : `-${to}`}.pdf`);
    await fs.writeFile(target, await out.save());
    outputs.push(target);
  }
  return { ok: true, message: `已拆分为 ${outputs.length} 个文件`, outputs };
}

async function merge(
  request: Extract<PdfActionRequest, { action: 'merge' }>,
  window: BrowserWindow | null
): Promise<PdfActionResult> {
  if (!window) return { ok: false, message: '窗口不可用' };
  const picked = await dialog.showOpenDialog(window, {
    title: '选择要合并的 PDF（按选择顺序）',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (picked.canceled || picked.filePaths.length < 2) {
    return { ok: false, message: '请至少选择 2 个 PDF' };
  }
  const save = await dialog.showSaveDialog(window, {
    title: '保存合并后的 PDF',
    defaultPath: path.join(path.dirname(request.filePath), 'merged.pdf'),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (save.canceled || !save.filePath) return { ok: false, message: '已取消' };

  const merged = await PDFDocument.create();
  for (const input of picked.filePaths) {
    const source = await PDFDocument.load(await readPdfBytes(input), { ignoreEncryption: true });
    const pages = await merged.copyPages(source, source.getPageIndices());
    for (const page of pages) merged.addPage(page);
  }
  await fs.writeFile(save.filePath, await merged.save());
  return {
    ok: true,
    message: `已合并 ${picked.filePaths.length} 个文件（${merged.getPageCount()} 页）`,
    outputs: [save.filePath],
  };
}

export async function runPdfAction(
  request: PdfActionRequest,
  window: BrowserWindow | null
): Promise<PdfActionResult> {
  try {
    const stat = await fs.stat(request.filePath).catch(() => null);
    if (!stat?.isFile()) return { ok: false, message: '文件不存在' };
    if (request.action === 'watermark') return await watermark(request);
    if (request.action === 'split') return await split(request, window);
    if (request.action === 'merge') return await merge(request, window);
    return { ok: false, message: `未知操作：${(request as { action: string }).action}` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

