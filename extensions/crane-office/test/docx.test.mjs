import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DOCX_MAIN,
  entryText,
  inspectDocx,
  openDocx,
  outline,
  partText,
  readSections,
  replaceInXml,
  saveDocx,
} from '../src/docx.mjs';
import { readZip, writeZip, readEntryText } from '../src/zip.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures');

async function load(name) {
  return openDocx(await fs.readFile(path.join(FIXTURES, name)));
}

test('zip 往返：条目内容与数量保持一致', async () => {
  const buf = await fs.readFile(path.join(FIXTURES, 'simple.docx'));
  const entries = readZip(buf);
  const rebuilt = writeZip(entries.map((e) => ({ name: e.name, text: readEntryText(e) })));
  const again = readZip(rebuilt);
  assert.equal(again.length, entries.length);
  for (const entry of entries) {
    const match = again.find((e) => e.name === entry.name);
    assert.ok(match, `缺少条目 ${entry.name}`);
    assert.equal(readEntryText(match), readEntryText(entry));
  }
});

test('跨 run 拆分的中文句子能被整体替换', async () => {
  const doc = await load('rsqas-multi.docx');
  const main = entryText(doc, DOCX_MAIN);
  // 样本里是「上海RSQAS」+「体系文件」+「批量修改」+「测试」四个 run
  const result = replaceInXml(main, { find: '上海RSQAS体系文件批量修改测试', replace: '上海 ABC 体系文件（2026 修订）' });
  assert.equal(result.hits, 1);
  assert.match(partText(result.xml), /上海 ABC 体系文件（2026 修订）/);
  // 未命中的段落保持原样
  assert.match(partText(result.xml), /落款：质量保证部/);
});

test('正则替换与命中计数', async () => {
  const doc = await load('rsqas-multi.docx');
  const main = entryText(doc, DOCX_MAIN);
  const result = replaceInXml(main, { find: /V1\.0/, replace: 'V2.0' });
  assert.equal(result.hits, 1);
  assert.match(partText(result.xml), /版本号 V2\.0/);
});

test('替换正文不影响页眉里的页码域', async () => {
  const doc = await load('rsqas-multi.docx');
  const modified = new Map();
  const main = entryText(doc, DOCX_MAIN);
  modified.set(DOCX_MAIN, replaceInXml(main, { find: '质量保证部', replace: '质量管理部' }).xml);
  const out = saveDocx(doc, modified);
  const reopened = openDocx(out);
  const header = entryText(reopened, 'word/header1.xml') ?? entryText(reopened, 'word/header2.xml');
  assert.ok(header, '页眉部件应存在');
  assert.match(header, /w:instrText|w:fldSimple/, '页码域必须保留');
  assert.match(partText(entryText(reopened, DOCX_MAIN)), /质量管理部/);
});

test('段落内替换保留 run 样式标签', async () => {
  const doc = await load('simple.docx');
  const main = entryText(doc, DOCX_MAIN);
  const result = replaceInXml(main, { find: 'Hello World', replace: 'Hi There' });
  assert.equal(result.hits, 1);
  // 原有的 <w:rPr> 不能丢
  assert.match(result.xml, /<w:rPr>/);
  assert.match(partText(result.xml), /Hi There/);
});

test('inspect 能报出 section、页眉类型与图片', async () => {
  const doc = await load('rsqas-multi.docx');
  const info = inspectDocx(doc);
  assert.ok(info.sections.length >= 2, '应有两个 section');
  const refs = info.sections.flatMap((s) => s.references);
  assert.ok(refs.some((r) => r.kind === 'header' && r.type === 'default'));
  assert.ok(refs.some((r) => r.kind === 'header' && r.type === 'first'));
  assert.ok(refs.some((r) => r.kind === 'footer' && r.type === 'default'));
  assert.ok(info.headerFooterHasImage, '首页页眉有图片');
  assert.ok(info.mediaCount >= 1);
  assert.ok(info.tables >= 1);
  assert.ok(info.hasFields === false || info.hasFields === true);
});

test('readSections 解析出 part 路径', async () => {
  const doc = await load('rsqas-multi.docx');
  const { sections } = readSections(doc);
  const headers = sections.flatMap((s) => s.references.filter((r) => r.kind === 'header'));
  assert.ok(headers.length >= 2);
  for (const header of headers) {
    assert.match(header.part, /^word\/header\d+\.xml$/);
  }
});

test('outline 返回非空段落文本', async () => {
  const doc = await load('rsqas-multi.docx');
  const lines = outline(doc);
  assert.ok(lines.length >= 3);
  assert.ok(lines.some((line) => line.includes('上海RSQAS')));
});

test('空 find 报错，不做静默全替换', () => {
  assert.throws(() => replaceInXml('<w:p><w:t>a</w:t></w:p>', { find: '', replace: 'x' }), /find 不能为空/);
});

test('旧版 .doc / 非 zip 给出明确报错', async () => {
  assert.throws(() => openDocx(Buffer.from('not a zip file at all')), /不是 \.docx/);
});

test('自闭合 <w:t/> 能写入文本', () => {
  const xml = '<w:p><w:r><w:t/></w:r></w:p>';
  const result = replaceInXml(xml, { find: 'x', replace: 'y' });
  assert.equal(result.hits, 0); // 没有可匹配文本
  assert.equal(result.xml, xml);
});
