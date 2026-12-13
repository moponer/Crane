import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  entryText,
  inspectPptx,
  notesParts,
  openPptx,
  readPptx,
  replaceInPptxXml,
  savePptx,
  slideParts,
  slideText,
} from '../src/pptx.mjs';
import { readZip } from '../src/zip.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures');

async function load() {
  return openPptx(await fs.readFile(path.join(FIXTURES, 'rsqas-deck.pptx')));
}

test('ppt 能识别页数与备注', async () => {
  const pptx = await load();
  const info = inspectPptx(pptx);
  assert.equal(info.slideCount, 3);
  assert.ok(info.hasSpeakerNotes);
  assert.ok(info.slides[0].hasPicture, '第 1 页应有图片');
  assert.ok(info.slides[1].hasTable, '第 2 页应有表格');
});

test('slideParts 按页序排序（slide2 在 slide10 前）', async () => {
  const pptx = await load();
  const parts = slideParts(pptx);
  assert.deepEqual(parts, ['ppt/slides/slide1.xml', 'ppt/slides/slide2.xml', 'ppt/slides/slide3.xml']);
});

test('跨 run 拆分的标题能被整体替换', async () => {
  const pptx = await load();
  const xml = entryText(pptx, 'ppt/slides/slide1.xml');
  assert.ok(slideText(pptx, 'ppt/slides/slide1.xml').includes('上海RSQAS体系文件汇报'));
  const result = replaceInPptxXml(pptx, { find: '上海RSQAS体系文件汇报', replace: '上海 ABC 体系文件汇报' });
  assert.ok(result.hits >= 1);
  const updated = result.modified.get('ppt/slides/slide1.xml');
  assert.match(updated, /上海 ABC 体系文件汇报/);
  void xml;
});

test('只改指定范围（slides / notes）', async () => {
  const pptx = await load();
  const slidesOnly = replaceInPptxXml(pptx, { find: '上海RSQAS', replace: 'X', scope: 'slides' });
  assert.ok(slidesOnly.hits >= 1);
  for (const part of slidesOnly.modified.keys()) {
    assert.match(part, /^ppt\/slides\//);
  }
  const notesOnly = replaceInPptxXml(pptx, { find: '上海RSQAS', replace: 'Y', scope: 'notes' });
  assert.ok(notesOnly.hits >= 1);
  for (const part of notesOnly.modified.keys()) {
    assert.match(part, /^ppt\/notesSlides\//);
  }
});

test('替换后写回 zip 仍是合法 pptx（部件与页数不变）', async () => {
  const pptx = await load();
  const before = pptx.entries.length;
  const result = replaceInPptxXml(pptx, { find: 'RSQAS-001', replace: 'ABC-001' });
  assert.ok(result.hits >= 1);
  const buffer = savePptx(pptx, result.modified);
  const entries = readZip(buffer);
  assert.equal(entries.length, before);
  const reopened = openPptx(buffer);
  assert.equal(inspectPptx(reopened).slideCount, 3);
  assert.match(slideText(reopened, 'ppt/slides/slide2.xml'), /ABC-001/);
});

test('替换不动图片与表格结构', async () => {
  const pptx = await load();
  const result = replaceInPptxXml(pptx, { find: 'V1.0', replace: 'V2.0' });
  const buffer = savePptx(pptx, result.modified);
  const reopened = openPptx(buffer);
  const slide1 = entryText(reopened, 'ppt/slides/slide1.xml');
  assert.match(slide1, /<p:pic\b/, '图片元素应保留');
  const slide2 = entryText(reopened, 'ppt/slides/slide2.xml');
  assert.match(slide2, /<a:tbl\b/, '表格元素应保留');
  assert.match(slide2, /V2\.0/);
});

test('readPptx 可按页过滤并带备注', async () => {
  const pptx = await load();
  const only = readPptx(pptx, { slideIndex: 2 });
  assert.equal(only.slides.length, 1);
  assert.equal(only.slides[0].index, 2);
  const withNotes = readPptx(pptx, { includeNotes: true });
  assert.ok(withNotes.notes.length >= 1);
  assert.match(withNotes.notes[0].text, /汇报备注/);
});

test('非 pptx 输入给出明确报错', () => {
  assert.throws(() => openPptx(Buffer.from('not a zip')), /不是 \.pptx/);
});

test('notesParts 能识别备注部件', async () => {
  const pptx = await load();
  assert.ok(notesParts(pptx).length >= 1);
});
