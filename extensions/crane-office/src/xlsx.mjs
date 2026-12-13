/**
 * xlsx 读写内核（基于 exceljs）。
 *
 * 与 docx 一致的保守原则：**只改单元格的值，不动样式、公式、图表、合并单元格**。
 * 替换时跳过公式单元格（公式文本本身不该被当成内容改），并在结果里报告跳过数。
 */
import ExcelJS from 'exceljs';

const cellPrimitive = (value) => {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    // 富文本 / 超链接 / 错误值
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text ?? '').join('');
    if (typeof value.text === 'string') return value.text;
    if (typeof value.result !== 'undefined') return String(value.result ?? '');
    if (typeof value.error === 'string') return value.error;
    return String(value);
  }
  return value;
};

export async function openWorkbook(filePath) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  return workbook;
}

export async function saveWorkbook(workbook, filePath) {
  await workbook.xlsx.writeFile(filePath);
}

/** 工作簿概况：每个 sheet 的行列数、是否含公式、首行内容。 */
export async function inspectXlsx(filePath) {
  const workbook = await openWorkbook(filePath);
  const sheets = [];
  workbook.eachSheet((worksheet) => {
    let rows = 0;
    let formulas = 0;
    worksheet.eachRow({ includeEmpty: false }, (row) => {
      rows += 1;
      row.eachCell({ includeEmpty: false }, (cell) => {
        if (cell.type === ExcelJS.ValueType.Formula || cell.formula) formulas += 1;
      });
    });
    sheets.push({
      name: worksheet.name,
      rowCount: rows,
      columnCount: worksheet.columnCount,
      actualRowCount: worksheet.actualRowCount,
      formulaCount: formulas,
      header: (worksheet.getRow(1).values || []).slice(1).map(cellPrimitive),
    });
  });
  return { file: filePath, sheetCount: sheets.length, sheets };
}

/**
 * 读单元格：返回二维数组（含公式标记）。
 * @param {{ filePath: string, sheet?: string, limit?: number, fromRow?: number }} options
 */
export async function readXlsx(options) {
  const { filePath } = options;
  const limit = options.limit ?? 200;
  const fromRow = options.fromRow ?? 1;
  const workbook = await openWorkbook(filePath);
  const worksheet = options.sheet ? workbook.getWorksheet(options.sheet) : workbook.worksheets[0];
  if (!worksheet) throw new Error(`工作表不存在：${options.sheet ?? '(第一个)'}`);

  const rows = [];
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber < fromRow) return;
    if (rows.length >= limit) return;
    const values = [];
    for (let col = 1; col <= worksheet.columnCount; col += 1) {
      const cell = row.getCell(col);
      const isFormula = cell.type === ExcelJS.ValueType.Formula || Boolean(cell.formula);
      // 合并单元格的从属格会返回主格值，重复显示会让表格看起来像"每列都一样"。
      // 从属格留空并打 merged 标记，前端就能保持版式而不误导。
      const isMergedSlave = Boolean(cell.isMerged && cell.master && cell.master.address !== cell.address);
      const formulaText = isFormula
        ? (typeof cell.formula === 'string' ? cell.formula : cell.value?.formula ?? '')
        : undefined;
      values.push({
        v: isMergedSlave ? '' : cellPrimitive(isFormula ? cell.value?.result ?? '' : cell.value),
        f: isFormula || undefined,
        fx: formulaText || undefined,
        m: isMergedSlave || undefined,
      });
    }
    rows.push({ row: rowNumber, values });
  });

  return {
    file: filePath,
    sheet: worksheet.name,
    sheets: workbook.worksheets.map((s) => s.name),
    columnCount: worksheet.columnCount,
    totalRows: worksheet.actualRowCount,
    truncated: worksheet.actualRowCount > fromRow + rows.length - 1,
    rows,
  };
}

/**
 * 单元格文本替换。
 * @param {{ filePath: string, find: string|RegExp, replace: string,
 *           sheets?: string[], dryRun?: boolean, matchWholeCell?: boolean,
 *           onBackup?: (path: string) => void }} options
 */
export async function replaceInXlsx(options) {
  const { filePath, find, replace } = options;
  if (typeof find === 'string' && find.length === 0) throw new Error('find 不能为空');
  const regex = typeof find === 'string' ? null : new RegExp(find.source, find.flags.includes('g') ? find.flags : `${find.flags}g`);

  const workbook = await openWorkbook(filePath);
  const targets = options.sheets && options.sheets.length
    ? options.sheets.map((name) => {
        const sheet = workbook.getWorksheet(name);
        if (!sheet) throw new Error(`工作表不存在：${name}`);
        return sheet;
      })
    : workbook.worksheets;

  const perSheet = [];
  let hits = 0;
  let skippedFormulas = 0;
  let scanned = 0;

  for (const worksheet of targets) {
    let sheetHits = 0;
    worksheet.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        const isFormula = cell.type === ExcelJS.ValueType.Formula || Boolean(cell.formula);
        if (isFormula) {
          skippedFormulas += 1;
          return;
        }
        const text = cellPrimitive(cell.value);
        if (typeof text === 'number' || typeof text === 'boolean') {
          scanned += 1;
          return;
        }
        const source = String(text ?? '');
        scanned += 1;
        if (!source) return;

        if (options.matchWholeCell) {
          const matched = regex
            ? (regex.lastIndex = 0, regex.test(source))
            : source === find;
          if (!matched) return;
          cell.value = replace;
          sheetHits += 1;
          return;
        }

        if (regex) {
          const matches = source.match(regex);
          if (!matches || matches.length === 0) return;
          regex.lastIndex = 0;
          cell.value = source.replace(regex, replace);
          sheetHits += matches.length;
          return;
        }
        if (!source.includes(find)) return;
        const occurrences = source.split(find).length - 1;
        cell.value = source.split(find).join(replace);
        sheetHits += occurrences;
      });
    });
    hits += sheetHits;
    perSheet.push({ sheet: worksheet.name, hits: sheetHits });
  }

  let backup;
  let written = false;
  if (hits > 0 && !options.dryRun) {
    backup = await options.onBackup?.(filePath);
    await saveWorkbook(workbook, filePath);
    written = true;
  }

  return { file: filePath, hits, scanned, skippedFormulas, sheets: perSheet, backedUp: backup, written };
}

/**
 * 批量写单元格。
 * @param {{ filePath: string, sheet?: string, cells: {address?: string, row?: number, col?: number, value: string|number|null}[],
 *           dryRun?: boolean, onBackup?: (path: string) => void }} options
 */
export async function writeXlsxCells(options) {
  const { filePath, cells } = options;
  if (!Array.isArray(cells) || cells.length === 0) throw new Error('cells 不能为空');
  const workbook = await openWorkbook(filePath);
  const worksheet = options.sheet ? workbook.getWorksheet(options.sheet) : workbook.worksheets[0];
  if (!worksheet) throw new Error(`工作表不存在：${options.sheet ?? '(第一个)'}`);

  const applied = [];
  for (const item of cells) {
    if (!item.address && (item.row === undefined || item.col === undefined)) {
      throw new Error('每个单元格需要 address 或 (row, col)');
    }
    const cell = item.address ? worksheet.getCell(item.address) : worksheet.getCell(item.row, item.col);
    if (cell.type === ExcelJS.ValueType.Formula || cell.formula) {
      throw new Error(`拒绝覆盖公式单元格 ${item.address ?? `${item.row},${item.col}`}`);
    }
    applied.push({ address: cell.address, before: cellPrimitive(cell.value), after: item.value ?? '' });
    cell.value = item.value ?? '';
  }

  let backup;
  if (!options.dryRun) {
    backup = await options.onBackup?.(filePath);
    await saveWorkbook(workbook, filePath);
  }
  return { file: filePath, sheet: worksheet.name, changes: applied, backedUp: backup, written: !options.dryRun };
}
