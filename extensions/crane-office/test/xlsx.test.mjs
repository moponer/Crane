import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  inspectXlsx,
  openWorkbook,
  readXlsx,
  replaceInXlsx,
  writeXlsxCells,
} from '../src/xlsx.mjs';
import { backupFile } from '../src/files.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures');

async function tempCopy(name) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-xlsx-'));
  const target = path.join(dir, name);
  await fs.copyFile(path.join(FIXTURES, name), target);
  return { dir, target };
}

test('inspect 报出工作表、行数与公式数', async () => {
  const info = await inspectXlsx(path.join(FIXTURES, 'rsqas-list.xlsx'));
  assert.equal(info.sheetCount, 2);
  assert.equal(info.sheets[0].name, '体系文件清单');
  assert.ok(info.sheets[0].rowCount >= 5);
  assert.ok(info.sheets[0].formulaCount >= 1, '应识别出公式');
  assert.equal(info.sheets[0].header[0], '序号');
});

test('read 返回二维值并标记公式', async () => {
  const data = await readXlsx({ filePath: path.join(FIXTURES, 'rsqas-list.xlsx'), limit: 20 });
  assert.equal(data.sheet, '体系文件清单');
  assert.ok(data.rows.length >= 5);
  const firstRow = data.rows[0];
  assert.equal(firstRow.values[0].v, '序号');
  const hasFormulaCell = data.rows.some((row) => row.values.some((cell) => cell.f));
  assert.ok(hasFormulaCell, '应标记出公式单元格');
});

test('read 支持指定工作表', async () => {
  const data = await readXlsx({ filePath: path.join(FIXTURES, 'rsqas-list.xlsx'), sheet: '页眉信息' });
  assert.equal(data.sheet, '页眉信息');
  assert.equal(data.rows[0].values[0].v, '单位');
});

test('替换文本命中并写回，保留公式与样式', async () => {
  const { target } = await tempCopy('rsqas-list.xlsx');
  const result = await replaceInXlsx({
    filePath: target,
    find: '上海RSQAS体系文件',
    replace: '上海 ABC 质量体系文件',
    onBackup: backupFile,
  });
  assert.ok(result.hits >= 2, `命中数应 >= 2，实际 ${result.hits}`);
  assert.ok(result.written);
  assert.ok(result.backedUp);
  await fs.access(`${target}.bak`);

  const workbook = await openWorkbook(target);
  const sheet = workbook.getWorksheet('体系文件清单');
  assert.match(String(sheet.getCell('B2').value), /上海 ABC 质量体系文件/);
  // 公式仍在
  assert.equal(sheet.getCell('B8').formula, 'SUM(B7:B7)');
  // 样式仍在（表头填充）
  assert.ok(sheet.getCell('A1').fill && sheet.getCell('A1').fill.fgColor, '表头样式应保留');
});

test('dryRun 不写文件、不备份', async () => {
  const { target } = await tempCopy('rsqas-list.xlsx');
  const before = await fs.readFile(target);
  const result = await replaceInXlsx({
    filePath: target,
    find: '上海RSQAS',
    replace: 'X',
    dryRun: true,
    onBackup: backupFile,
  });
  assert.ok(result.hits >= 1);
  assert.equal(result.written, false);
  assert.equal(result.backedUp, undefined);
  assert.ok(before.equals(await fs.readFile(target)));
  await assert.rejects(fs.access(`${target}.bak`));
});

test('正则替换按次数累计命中', async () => {
  const { target } = await tempCopy('rsqas-list.xlsx');
  const result = await replaceInXlsx({
    filePath: target,
    find: /RSQAS-\d+/g,
    replace: 'ABC-999',
    dryRun: true,
  });
  assert.ok(result.hits >= 1);
});

test('matchWholeCell 只整格匹配', async () => {
  const { target } = await tempCopy('rsqas-list.xlsx');
  const partial = await replaceInXlsx({ filePath: target, find: '质量手册', replace: 'Q', dryRun: true });
  const whole = await replaceInXlsx({
    filePath: target,
    find: '质量手册',
    replace: 'Q',
    dryRun: true,
    matchWholeCell: true,
  });
  assert.equal(partial.hits, whole.hits, '整格匹配在同一格上命中数应一致');
});

test('跳过公式单元格并计数', async () => {
  const { target } = await tempCopy('rsqas-list.xlsx');
  const result = await replaceInXlsx({ filePath: target, find: 'SUM', replace: 'XX', dryRun: true });
  assert.equal(result.hits, 0, '公式文本不应被替换');
  assert.ok(result.skippedFormulas >= 1);
});

test('writeXlsxCells 写值并拒绝覆盖公式', async () => {
  const { target } = await tempCopy('rsqas-list.xlsx');
  const ok = await writeXlsxCells({
    filePath: target,
    cells: [{ address: 'B2', value: '改过的文件名' }],
    onBackup: backupFile,
  });
  assert.ok(ok.written);
  assert.equal(ok.changes[0].address, 'B2');
  const workbook = await openWorkbook(target);
  assert.equal(workbook.getWorksheet('体系文件清单').getCell('B2').value, '改过的文件名');

  await assert.rejects(
    writeXlsxCells({ filePath: target, cells: [{ address: 'B8', value: 'x' }], dryRun: true }),
    /拒绝覆盖公式单元格/
  );
});

test('不存在的工作表给出明确报错', async () => {
  const { target } = await tempCopy('rsqas-list.xlsx');
  await assert.rejects(readXlsx({ filePath: target, sheet: '不存在' }), /工作表不存在/);
});
