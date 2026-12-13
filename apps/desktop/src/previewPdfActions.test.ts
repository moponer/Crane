import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// electron 在单测环境不可用，这里只桩掉 dialog（runPdfAction 只用它弹选择框）
vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn(),
  },
}));

const { runPdfAction } = await import('./previewPdfActions');
const electron = await import('electron');

async function makePdf(filePath: string, pages: number, label = 'Test'): Promise<void> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i += 1) {
    const page = doc.addPage([300, 400]);
    page.drawText(`${label} page ${i}`, { x: 20, y: 360, size: 14, font });
  }
  await fs.writeFile(filePath, await doc.save());
}

async function pageCount(filePath: string): Promise<number> {
  // jsdom 环境下 Buffer 与全局 Uint8Array 不同源，pdf-lib 的 instanceof 会拒绝，这里复制一份
  const raw = await fs.readFile(filePath);
  const bytes = new Uint8Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const doc = await PDFDocument.load(bytes);
  return doc.getPageCount();
}

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'crane-pdf-actions-'));
}

describe('runPdfAction', () => {
  it('文件不存在时返回可读错误', async () => {
    const result = await runPdfAction(
      { action: 'watermark', filePath: path.join(os.tmpdir(), 'nope.pdf'), text: 'X' },
      null
    );
    expect(result.ok).toBe(false);
    expect(result.message).toContain('文件不存在');
  });

  it('加水印输出到 -watermark.pdf，原文件不变，页数保持', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'doc.pdf');
    await makePdf(file, 2);
    const before = await fs.readFile(file);

    const result = await runPdfAction({ action: 'watermark', filePath: file, text: 'INTERNAL' }, null);
    expect(result.ok).toBe(true);
    expect(result.outputs?.[0]).toBe(path.join(dir, 'doc-watermark.pdf'));
    await fs.access(path.join(dir, 'doc-watermark.pdf'));
    assert.ok(before.equals(await fs.readFile(file)), '原文件不应被改动');
    expect(await pageCount(path.join(dir, 'doc-watermark.pdf'))).toBe(2);
  });

  it('水印文字为空时报错', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'doc.pdf');
    await makePdf(file, 1);
    const result = await runPdfAction({ action: 'watermark', filePath: file, text: '   ' }, null);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('水印文字不能为空');
  });

  it('拆分每页一个文件', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'doc.pdf');
    const outDir = path.join(dir, 'out');
    await makePdf(file, 3);

    vi.mocked(electron.dialog.showOpenDialog).mockResolvedValue({
      canceled: false,
      filePaths: [outDir],
    } as never);

    const result = await runPdfAction({ action: 'split', filePath: file, everyPage: true }, {} as never);
    expect(result.ok).toBe(true);
    expect(result.outputs).toHaveLength(3);
    for (const output of result.outputs ?? []) {
      expect(await pageCount(output)).toBe(1);
    }
  });

  it('拆分页码范围，越界报错', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'doc.pdf');
    const outDir = path.join(dir, 'out');
    await makePdf(file, 4);
    vi.mocked(electron.dialog.showOpenDialog).mockResolvedValue({
      canceled: false,
      filePaths: [outDir],
    } as never);

    const ok = await runPdfAction(
      { action: 'split', filePath: file, ranges: ['1-2', '3-4'] },
      {} as never
    );
    expect(ok.ok).toBe(true);
    expect(ok.outputs).toHaveLength(2);
    expect(await pageCount(ok.outputs![0])).toBe(2);

    const bad = await runPdfAction({ action: 'split', filePath: file, ranges: ['1-9'] }, {} as never);
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain('越界');
  });

  it('拆分未选目录时返回已取消', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'doc.pdf');
    await makePdf(file, 2);
    vi.mocked(electron.dialog.showOpenDialog).mockResolvedValue({
      canceled: true,
      filePaths: [],
    } as never);
    const result = await runPdfAction({ action: 'split', filePath: file, everyPage: true }, {} as never);
    expect(result.ok).toBe(false);
    expect(result.message).toBe('已取消');
  });

  it('合并按选择顺序输出，页数相加', async () => {
    const dir = await tempDir();
    const a = path.join(dir, 'a.pdf');
    const b = path.join(dir, 'b.pdf');
    const output = path.join(dir, 'merged.pdf');
    await makePdf(a, 2, 'A');
    await makePdf(b, 3, 'B');

    vi.mocked(electron.dialog.showOpenDialog).mockResolvedValue({
      canceled: false,
      filePaths: [a, b],
    } as never);
    vi.mocked(electron.dialog.showSaveDialog).mockResolvedValue({
      canceled: false,
      filePath: output,
    } as never);

    const result = await runPdfAction({ action: 'merge', filePath: a }, {} as never);
    expect(result.ok).toBe(true);
    expect(await pageCount(output)).toBe(5);
  });

  it('合并少于 2 个文件时拒绝', async () => {
    const dir = await tempDir();
    const a = path.join(dir, 'a.pdf');
    await makePdf(a, 1);
    vi.mocked(electron.dialog.showOpenDialog).mockResolvedValue({
      canceled: false,
      filePaths: [a],
    } as never);
    const result = await runPdfAction({ action: 'merge', filePath: a }, {} as never);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('至少选择 2 个');
  });

  it('无窗口时合并直接报错（不崩）', async () => {
    const dir = await tempDir();
    const a = path.join(dir, 'a.pdf');
    await makePdf(a, 1);
    const result = await runPdfAction({ action: 'merge', filePath: a }, null);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('窗口不可用');
  });
});
