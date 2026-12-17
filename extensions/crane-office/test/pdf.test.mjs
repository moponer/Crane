import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  extractPdfText,
  inspectPdf,
  mergePdfs,
  readPdfBinary,
  splitPdf,
  watermarkPdf,
} from '../src/pdf.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures');
const REPORT = path.join(FIXTURES, 'rsqas-report.pdf');
const APPENDIX = path.join(FIXTURES, 'rsqas-appendix.pdf');

async function tempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'crane-pdf-'));
}

test('inspect 报出页数与横竖版', async () => {
  const info = await inspectPdf(REPORT);
  assert.equal(info.pageCount, 4);
  assert.ok(info.pages[0].width > 0 && info.pages[0].height > info.pages[0].width, 'A4 竖版');
  assert.ok(info.pages[2].landscape, '第 3 页应为横向');
  assert.ok(info.textChars > 30, '应有可抽取文本');
  assert.equal(info.looksScanned, false);
});

test('extract 抽取每页文本，可按页过滤', async () => {
  const all = await extractPdfText({ filePath: REPORT });
  assert.equal(all.pages.length, 4);
  assert.match(all.pages[0].text, /上海RSQAS体系文件报告/);
  assert.match(all.pages[1].text, /RSQAS-001/);

  const only = await extractPdfText({ filePath: REPORT, pages: [2] });
  assert.equal(only.pages.length, 1);
  assert.equal(only.pages[0].index, 2);
  assert.match(only.pages[0].text, /文件清单/);
});

test('空页被识别为无文本', async () => {
  const info = await inspectPdf(REPORT);
  assert.equal(info.pages[3].textChars, 0, '第 4 页应为空白页');
});

test('merge 按顺序合并并保留页数', async () => {
  const dir = await tempDir();
  const output = path.join(dir, 'merged.pdf');
  const result = await mergePdfs({ inputs: [REPORT, APPENDIX], output });
  assert.equal(result.totalPages, 5);
  assert.equal(result.sources[0].pages, 4);
  assert.equal(result.sources[1].pages, 1);

  const info = await inspectPdf(output);
  assert.equal(info.pageCount, 5);
  const text = await extractPdfText({ filePath: output, pages: [5] });
  assert.match(text.pages[0].text, /附录A|Appendix A/);
});

test('merge 少于 2 个输入报错', async () => {
  await assert.rejects(mergePdfs({ inputs: [REPORT], output: 'x.pdf' }), /至少需要 2 个/);
});

test('split 按范围拆分并校验越界', async () => {
  const dir = await tempDir();
  const result = await splitPdf({ filePath: REPORT, outputDir: dir, ranges: ['1-2', '3-4'] });
  assert.equal(result.outputs.length, 2);
  assert.equal(result.outputs[0].pageCount, 2);
  assert.equal(result.outputs[1].pageCount, 2);

  const first = await inspectPdf(result.outputs[0].file);
  assert.equal(first.pageCount, 2);
  const t = await extractPdfText({ filePath: result.outputs[0].file, pages: [1] });
  assert.match(t.pages[0].text, /上海RSQAS体系文件报告/);

  await assert.rejects(
    splitPdf({ filePath: REPORT, outputDir: dir, ranges: ['1-9'] }),
    /页码范围越界/
  );
});

test('split everyPage 生成 N 个单页文件', async () => {
  const dir = await tempDir();
  const result = await splitPdf({ filePath: REPORT, outputDir: dir, everyPage: true });
  assert.equal(result.outputs.length, 4);
  for (const out of result.outputs) assert.equal(out.pageCount, 1);
});

test('watermark 写入水印且页数不变、原文本仍在', async () => {
  const dir = await tempDir();
  const output = path.join(dir, 'marked.pdf');
  const result = await watermarkPdf({ filePath: REPORT, output, text: '内部文件', opacity: 0.2 });
  assert.equal(result.pages, 4);
  assert.ok(result.written);
  assert.equal(result.opacity, 0.2);

  const info = await inspectPdf(output);
  assert.equal(info.pageCount, 4, '水印不应改变页数');
  const text = await extractPdfText({ filePath: output, pages: [1] });
  assert.match(text.pages[0].text, /上海RSQAS体系文件报告/, '原文本应保留');
});

test('watermark 空文字报错，dryRun 不写文件', async () => {
  await assert.rejects(watermarkPdf({ filePath: REPORT, text: '  ' }), /水印文字不能为空/);
  const dir = await tempDir();
  const output = path.join(dir, 'dry.pdf');
  const result = await watermarkPdf({ filePath: REPORT, output, text: 'X', dryRun: true });
  assert.equal(result.written, false);
  await assert.rejects(fs.access(output));
});

test('readPdfBinary 返回 base64 并限制大小', async () => {
  const bin = await readPdfBinary(REPORT);
  assert.equal(bin.size, (await fs.stat(REPORT)).size);
  const buf = Buffer.from(bin.base64, 'base64');
  assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
  await assert.rejects(readPdfBinary(REPORT, 10), /文件过大/);
});

test('extract 忽略越界页并去重', async () => {
  const result = await extractPdfText({ filePath: REPORT, pages: [2, 2, 99, 0] });
  assert.deepEqual(result.pages.map((p) => p.index), [2]);
  assert.equal(result.pageCount, 4);
});

test('非 PDF 输入给出中文报错', async () => {
  const fake = path.join(FIXTURES, 'simple.docx');
  await assert.rejects(inspectPdf(fake), /PDF 文件损坏或不是有效的 PDF/);
});

test('split 重复范围会报错而不是静默覆盖', async () => {
  const dir = await tempDir();
  await assert.rejects(
    splitPdf({ filePath: REPORT, outputDir: dir, ranges: ['1-2', '1-2'] }),
    /拆分范围重复/
  );
});

test('watermark 自动创建输出目录', async () => {
  const dir = await tempDir();
  const output = path.join(dir, 'nested', 'out', 'marked.pdf');
  const result = await watermarkPdf({ filePath: REPORT, output, text: 'X', dryRun: false });
  assert.equal(result.written, true);
  const info = await inspectPdf(output);
  assert.equal(info.pageCount, 4);
});

test('merge 缺少输出路径报错', async () => {
  await assert.rejects(mergePdfs({ inputs: [REPORT, APPENDIX] }), /缺少输出路径/);
});
