import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { entryText, openDocx, partText, DOCX_MAIN } from '../src/docx.mjs';
import {
  backupFile,
  describeDocx,
  listOfficeFiles,
  replaceInDirectory,
  replaceInDocxFile,
  replacePartText,
  setHeaderFooterText,
} from '../src/files.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures');

async function tempCopy(name) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-office-'));
  const target = path.join(dir, name);
  await fs.copyFile(path.join(FIXTURES, name), target);
  return { dir, target };
}

test('文件级替换：正文命中并写回，保留备份', async () => {
  const { target } = await tempCopy('rsqas-multi.docx');
  const result = await replaceInDocxFile({
    filePath: target,
    find: '落款：质量保证部',
    replace: '落款：质量管理部',
    scope: 'body',
  });
  assert.equal(result.hits, 1);
  assert.ok(result.backedUp, '应生成 .bak');
  await fs.access(`${target}.bak`);

  const doc = await openDocx(await fs.readFile(target));
  assert.match(partText(entryText(doc, DOCX_MAIN)), /质量管理部/);
});

test('dryRun 不写文件、不产生备份', async () => {
  const { target } = await tempCopy('rsqas-multi.docx');
  const before = await fs.readFile(target);
  const result = await replaceInDocxFile({
    filePath: target,
    find: '质量保证部',
    replace: 'X',
    dryRun: true,
  });
  assert.equal(result.hits, 1);
  assert.equal(result.written, false);
  assert.equal(result.backedUp, undefined);
  const after = await fs.readFile(target);
  assert.ok(before.equals(after), 'dryRun 不应改动文件');
  await assert.rejects(fs.access(`${target}.bak`));
});

test('scope=headers 只改页眉，不动正文', async () => {
  const { target } = await tempCopy('rsqas-multi.docx');
  const result = await replaceInDocxFile({
    filePath: target,
    find: '上海RSQAS体系文件',
    replace: '上海 ABC 体系文件',
    scope: 'headers',
  });
  assert.ok(result.hits >= 1);
  const doc = await openDocx(await fs.readFile(target));
  assert.match(partText(entryText(doc, DOCX_MAIN)), /上海RSQAS体系文件/, '正文不应被改');
});

test('setHeaderFooterText 写默认页眉并保留页码域', async () => {
  const { target } = await tempCopy('rsqas-multi.docx');
  const result = await setHeaderFooterText({
    filePath: target,
    kind: 'header',
    type: 'default',
    text: '上海 ABC 体系文件（2026 修订）',
  });
  assert.ok(result.written);
  const doc = await openDocx(await fs.readFile(target));
  const headerXml = entryText(doc, result.part);
  assert.match(partText(headerXml), /上海 ABC 体系文件（2026 修订）/);
  assert.match(headerXml, /w:instrText|w:fldSimple/, '页码域必须保留');
});

test('setHeaderFooterText 对不存在的类型给出可读原因', async () => {
  const { target } = await tempCopy('simple.docx');
  const result = await setHeaderFooterText({
    filePath: target,
    kind: 'header',
    type: 'even',
    text: 'x',
  });
  assert.equal(result.written, false);
  assert.match(result.reason, /没有 header\(even\)/);
});

test('replacePartText 只写第一个文本节点，其余清空', () => {
  const xml = '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>old</w:t></w:r><w:r><w:t>more</w:t></w:r></w:p>';
  const out = replacePartText(xml, 'new');
  assert.match(out, /<w:b\/>/);
  assert.match(out, /<w:t xml:space="preserve">new<\/w:t>|<w:t>new<\/w:t>/);
  assert.match(out, /<w:t><\/w:t>|<w:t\/>/);
  assert.doesNotMatch(out, /old|more/);
});

test('批量替换：递归处理子目录并汇总', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-office-batch-'));
  await fs.mkdir(path.join(dir, 'sub'));
  await fs.copyFile(path.join(FIXTURES, 'simple.docx'), path.join(dir, 'a.docx'));
  await fs.copyFile(path.join(FIXTURES, 'simple.docx'), path.join(dir, 'sub', 'b.docx'));
  const result = await replaceInDirectory({
    directory: dir,
    find: 'plain paragraph',
    replace: 'replaced text',
  });
  assert.equal(result.files, 2);
  assert.equal(result.totalHits, 2);
  assert.ok(result.results.every((r) => r.ok));
});

test('批量替换跳过临时锁文件 ~$xxx.docx', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-office-lock-'));
  await fs.copyFile(path.join(FIXTURES, 'simple.docx'), path.join(dir, '~$locked.docx'));
  const result = await replaceInDirectory({ directory: dir, find: 'a', replace: 'b' });
  assert.equal(result.files, 0);
});

test('describeDocx 给出正文与页眉页脚文本', async () => {
  const { target } = await tempCopy('rsqas-multi.docx');
  const info = await describeDocx(target);
  assert.match(info.body, /上海RSQAS体系文件/);
  assert.ok(info.headers.length >= 1);
  assert.ok(info.headers.some((h) => h.hasField || h.hasImage));
});

test('备份不覆盖既有 .bak（第二次加时间戳）', async () => {
  const { target } = await tempCopy('simple.docx');
  const first = await backupFile(target);
  const second = await backupFile(target);
  assert.equal(first, `${target}.bak`);
  assert.notEqual(second, first);
  await fs.access(second);
});

test('listOfficeFiles 列出 docx/xlsx/pptx/pdf，跳过备份与锁文件', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-office-list-'));
  await fs.copyFile(path.join(FIXTURES, 'simple.docx'), path.join(dir, 'simple.docx'));
  await fs.copyFile(path.join(FIXTURES, 'rsqas-list.xlsx'), path.join(dir, 'list.xlsx'));
  await fs.copyFile(path.join(FIXTURES, 'rsqas-deck.pptx'), path.join(dir, 'deck.pptx'));
  await fs.copyFile(path.join(FIXTURES, 'rsqas-appendix.pdf'), path.join(dir, 'appendix.pdf'));
  await fs.copyFile(path.join(FIXTURES, 'simple.docx'), path.join(dir, 'simple.docx.bak'));
  await fs.copyFile(path.join(FIXTURES, 'simple.docx'), path.join(dir, '~$lock.docx'));
  const files = await listOfficeFiles(dir, 20);
  assert.deepEqual(
    files.map((f) => `${f.kind}:${f.name}`),
    ['pdf:appendix.pdf', 'pptx:deck.pptx', 'xlsx:list.xlsx', 'docx:simple.docx']
  );
  assert.equal((await listOfficeFiles(dir, 2)).length, 2);
});
