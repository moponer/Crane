import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Droplets,
  FolderOpen,
  Maximize2,
  Minimize2,
  PanelRightClose,
  RefreshCw,
  Scissors,
  WrapText,
  X,
} from 'lucide-react';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { WorkBook } from 'xlsx';
import MarkdownContent from './MarkdownContent';
import { FileTypeIcon } from './ui/file-change';
import { Button } from './ui/button';
import { defineMessages, useIntl } from '../i18n';
import { cn } from '../utils';
import { usePreviewPanel } from '../contexts/PreviewPanelContext';
import { PreviewBaseContext } from '../contexts/PreviewBaseContext';
import { dirName } from '../utils/previewPath';

const i18n = defineMessages({
  preview: {
    id: 'previewPanel.preview',
    defaultMessage: 'Preview',
  },
  empty: {
    id: 'previewPanel.empty',
    defaultMessage: 'Open a file from chat to preview it here.',
  },
  loading: {
    id: 'previewPanel.loading',
    defaultMessage: 'Loading…',
  },
  unsupported: {
    id: 'previewPanel.unsupported',
    defaultMessage: 'This file cannot be previewed here. Use the button above to open it in the system.',
  },
  openInSystem: {
    id: 'previewPanel.openInSystem',
    defaultMessage: 'Open in system',
  },
  openFolder: {
    id: 'previewPanel.openFolder',
    defaultMessage: 'Open containing folder',
  },
  binaryUnavailable: {
    id: 'previewPanel.binaryUnavailable',
    defaultMessage: 'This file format cannot be previewed inline.',
  },
  spreadsheetError: {
    id: 'previewPanel.spreadsheetError',
    defaultMessage: 'Unable to read this spreadsheet.',
  },
  documentError: {
    id: 'previewPanel.documentError',
    defaultMessage: 'Unable to render this document.',
  },
  refresh: {
    id: 'previewPanel.refresh',
    defaultMessage: 'Refresh',
  },
  viewRendered: {
    id: 'previewPanel.viewRendered',
    defaultMessage: 'Rendered',
  },
  viewCode: {
    id: 'previewPanel.viewCode',
    defaultMessage: 'Source',
  },
  expand: {
    id: 'previewPanel.expand',
    defaultMessage: 'Expand preview',
  },
  collapse: {
    id: 'previewPanel.collapse',
    defaultMessage: 'Collapse preview',
  },
  closePreview: {
    id: 'previewPanel.closePreview',
    defaultMessage: 'Close preview',
  },
  pdfActions: {
    id: 'previewPanel.pdfActions',
    defaultMessage: 'PDF actions',
  },
  watermark: {
    id: 'previewPanel.watermark',
    defaultMessage: 'Watermark',
  },
  watermarkPlaceholder: {
    id: 'previewPanel.watermarkPlaceholder',
    defaultMessage: 'Watermark text, e.g. Internal use only',
  },
  watermarkApply: {
    id: 'previewPanel.watermarkApply',
    defaultMessage: 'Apply watermark',
  },
  split: {
    id: 'previewPanel.split',
    defaultMessage: 'Split',
  },
  splitEveryPage: {
    id: 'previewPanel.splitEveryPage',
    defaultMessage: 'One file per page',
  },
  splitRanges: {
    id: 'previewPanel.splitRanges',
    defaultMessage: 'Page ranges',
  },
  splitRangesPlaceholder: {
    id: 'previewPanel.splitRangesPlaceholder',
    defaultMessage: 'e.g. 1-3, 4-6',
  },
  merge: {
    id: 'previewPanel.merge',
    defaultMessage: 'Merge with…',
  },
  working: {
    id: 'previewPanel.working',
    defaultMessage: 'Working…',
  },
  spreadsheetTruncated: {
    id: 'previewPanel.spreadsheetTruncated',
    defaultMessage:
      'Preview truncated: showing the first {rows} rows and {columns} columns.',
  },
  pdfRenderFailed: {
    id: 'previewPanel.pdfRenderFailed',
    defaultMessage: 'Unable to render this PDF.',
  },
  findPlaceholder: {
    id: 'previewPanel.findPlaceholder',
    defaultMessage: 'Find in file',
  },
  findNoResults: {
    id: 'previewPanel.findNoResults',
    defaultMessage: 'No results',
  },
  findPrevious: {
    id: 'previewPanel.findPrevious',
    defaultMessage: 'Previous match',
  },
  findNext: {
    id: 'previewPanel.findNext',
    defaultMessage: 'Next match',
  },
  toggleWrap: {
    id: 'previewPanel.toggleWrap',
    defaultMessage: 'Toggle line wrapping',
  },
  copyFile: {
    id: 'previewPanel.copyFile',
    defaultMessage: 'Copy file content',
  },
});

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

interface PreviewData {
  kind: string;
  path: string;
  text?: string;
  dataUrl?: string;
  srcUrl?: string;
  language?: string;
  message?: string;
}

const PREVIEW_EVENT = 'crane:preview-file';

function baseName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

/** 0 → A、25 → Z、26 → AA：表格列标号（与 Excel 一致）。 */
function columnLabel(index: number): string {
  let label = '';
  let value = index;
  while (value >= 0) {
    label = String.fromCharCode((value % 26) + 65) + label;
    value = Math.floor(value / 26) - 1;
  }
  return label;
}

function languageLabel(data: PreviewData): string {
  if (data.kind === 'markdown') return 'Markdown';
  if (data.kind === 'image') return 'Image';
  if (data.kind === 'pdf') return 'PDF';
  if (data.kind === 'spreadsheet') return 'Spreadsheet';
  if (data.kind === 'document') return 'Document';
  if (data.kind === 'html') return 'HTML';
  const language = data.language?.trim();
  return language ? language.toUpperCase() : '';
}

async function dataUrlToArrayBuffer(dataUrl: string): Promise<ArrayBuffer> {
  const comma = dataUrl.indexOf(',');
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

const MAX_SHEET_ROWS = 200;
const MAX_SHEET_COLUMNS = 30;

type SheetCell = { text: string; colSpan: number; rowSpan: number; covered: boolean };
type SheetTable = {
  name: string;
  rows: SheetCell[][];
  columnCount: number;
  totalRows: number;
  totalColumns: number;
};

function SpreadsheetPreview({ dataUrl }: { dataUrl: string }) {
  const intl = useIntl();
  const [tables, setTables] = useState<SheetTable[]>([]);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setTables([]);
    setActive(0);
    (async () => {
      try {
        const XLSX = await import('xlsx');
        const buffer = await dataUrlToArrayBuffer(dataUrl);
        const workbook: WorkBook = XLSX.read(buffer, { type: 'array' });
        const parsed = workbook.SheetNames.map((name) => {
          const sheet = workbook.Sheets[name];
          const raw = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
            header: 1,
            defval: '',
            raw: false,
          });
          const rowCount = Math.min(raw.length, MAX_SHEET_ROWS);
          const fullColumnCount = raw.reduce(
            (max, row) => Math.max(max, Array.isArray(row) ? row.length : 0),
            0
          );
          const columnCount = Math.min(fullColumnCount, MAX_SHEET_COLUMNS);
          const cells: SheetCell[][] = Array.from({ length: rowCount }, () =>
            Array.from({ length: columnCount }, () => ({
              text: '',
              colSpan: 1,
              rowSpan: 1,
              covered: false,
            }))
          );
          for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
            const row = Array.isArray(raw[rowIndex]) ? raw[rowIndex] : [];
            for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
              const value = row[columnIndex];
              cells[rowIndex][columnIndex].text = value == null ? '' : String(value);
            }
          }
          for (const merge of sheet['!merges'] ?? []) {
            const startRow = Math.max(0, merge.s.r);
            const endRow = Math.min(rowCount - 1, merge.e.r);
            const startColumn = Math.max(0, merge.s.c);
            const endColumn = Math.min(columnCount - 1, merge.e.c);
            if (startRow > endRow || startColumn > endColumn) continue;
            const anchor = cells[startRow][startColumn];
            anchor.colSpan = endColumn - startColumn + 1;
            anchor.rowSpan = endRow - startRow + 1;
            for (let rowIndex = startRow; rowIndex <= endRow; rowIndex += 1) {
              for (let columnIndex = startColumn; columnIndex <= endColumn; columnIndex += 1) {
                if (rowIndex !== startRow || columnIndex !== startColumn) {
                  cells[rowIndex][columnIndex].covered = true;
                }
              }
            }
          }
          return { name, rows: cells, columnCount, totalRows: raw.length, totalColumns: fullColumnCount };
        });
        if (!cancelled) {
          setTables(parsed.filter((table) => table.columnCount > 0));
          setLoading(false);
        }
      } catch (parseError) {
        if (!cancelled) {
          setError(parseError instanceof Error ? parseError.message : String(parseError));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dataUrl]);

  if (loading) return <p className="text-xs text-text-secondary">{intl.formatMessage(i18n.loading)}</p>;
  if (error || tables.length === 0) {
    return (
      <p className="text-xs text-text-danger">
        {error ?? intl.formatMessage(i18n.spreadsheetError)}
      </p>
    );
  }

  const table = tables[Math.min(active, tables.length - 1)];
  return (
    <div className="space-y-2">
      {tables.length > 1 && (
        <div className="flex flex-wrap gap-1">
          {tables.map((item, index) => (
            <button
              key={item.name}
              type="button"
              onClick={() => setActive(index)}
              className={
                index === active
                  ? 'rounded-md bg-background-info/15 px-2 py-1 text-xs font-medium text-text-info'
                  : 'rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-background-secondary'
              }
            >
              {item.name}
            </button>
          ))}
        </div>
      )}
      <div className="max-h-[calc(100vh-220px)] overflow-auto rounded-md border border-border-primary">
        <table className="min-w-full border-collapse text-xs">
          <thead className="sticky top-0 z-10">
            <tr>
              <th className="w-8 border-b border-r border-border-primary bg-background-tertiary px-1 py-1 text-[10px] font-normal text-text-tertiary" />
              {Array.from({ length: table.columnCount }, (_, columnIndex) => (
                <th
                  key={columnIndex}
                  className="border-b border-r border-border-primary bg-background-tertiary px-2 py-1 text-left text-[10px] font-normal text-text-tertiary last:border-r-0"
                >
                  {columnLabel(columnIndex)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, rowIndex) => (
              <tr key={rowIndex} className="border-b border-border-primary last:border-b-0">
                {row.map((cell, columnIndex) =>
                  cell.covered ? null : (
                    <td
                      key={columnIndex}
                      colSpan={cell.colSpan}
                      rowSpan={cell.rowSpan}
                      className={cn(
                        'max-w-[220px] whitespace-pre-wrap break-words border-r border-border-primary px-2 py-1 align-top last:border-r-0',
                        rowIndex === 0
                          ? 'bg-background-secondary font-medium text-text-primary'
                          : 'text-text-secondary'
                      )}
                    >
                      {cell.text}
                    </td>
                  )
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(table.totalRows > MAX_SHEET_ROWS || table.totalColumns > MAX_SHEET_COLUMNS) && (
        <p className="text-[11px] text-text-tertiary">
          {intl.formatMessage(i18n.spreadsheetTruncated, {
            rows: Math.min(table.totalRows, MAX_SHEET_ROWS),
            columns: Math.min(table.totalColumns, MAX_SHEET_COLUMNS),
          })}
        </p>
      )}
    </div>
  );
}

function DocumentPreview({ dataUrl }: { dataUrl: string }) {
  const intl = useIntl();
  const hostRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const fitToWidth = useCallback(() => {
    const host = hostRef.current;
    const section = host?.querySelector<HTMLElement>('section.docx-preview');
    if (!host || !section) return;
    section.style.zoom = '1';
    const width = section.getBoundingClientRect().width;
    if (width > 0 && width > host.clientWidth) {
      section.style.zoom = String(host.clientWidth / width);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const { renderAsync } = await import('docx-preview');
        const buffer = await dataUrlToArrayBuffer(dataUrl);
        if (cancelled || !hostRef.current) return;
        hostRef.current.innerHTML = '';
        await renderAsync(buffer, hostRef.current, undefined, {
          className: 'docx-preview',
          inWrapper: true,
          breakPages: false,
          ignoreWidth: false,
          ignoreHeight: true,
        });
        if (!cancelled) {
          fitToWidth();
          setLoading(false);
        }
      } catch (renderError) {
        if (!cancelled) {
          setError(renderError instanceof Error ? renderError.message : String(renderError));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dataUrl, fitToWidth]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitToWidth);
    });
    observer.observe(host);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [fitToWidth]);

  return (
    <div className="relative min-h-24">
      <div ref={hostRef} className="docx-preview-host overflow-auto" />
      {loading && (
        <p className="text-xs text-text-secondary">{intl.formatMessage(i18n.loading)}</p>
      )}
      {error && (
        <p className="text-xs text-text-danger">
          {error || intl.formatMessage(i18n.documentError)}
        </p>
      )}
    </div>
  );
}

/**
 * PDF 操作条：加水印 / 拆分 / 合并。只做非重排操作，原文件永不覆盖
 * （加水印输出 `<name>-watermark.pdf`，拆分/合并由对话框选目标）。
 */
function PdfActions({ filePath, onDone }: { filePath: string; onDone: () => void }) {
  const intl = useIntl();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [splitMode, setSplitMode] = useState<'every' | 'ranges'>('every');
  const [ranges, setRanges] = useState('');

  const run = async (action: 'watermark' | 'split' | 'merge') => {
    setBusy(action);
    setStatus(null);
    try {
      const request: Parameters<typeof window.electron.preview.pdfAction>[0] = { action, filePath };
      if (action === 'watermark') {
        if (!text.trim()) {
          setStatus({ ok: false, message: intl.formatMessage(i18n.watermarkPlaceholder) });
          setBusy(null);
          return;
        }
        request.text = text.trim();
        request.opacity = 0.18;
        request.size = 48;
      }
      if (action === 'split') {
        if (splitMode === 'every') request.everyPage = true;
        else
          request.ranges = ranges
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean);
        if (splitMode === 'ranges' && (!request.ranges || request.ranges.length === 0)) {
          setStatus({ ok: false, message: intl.formatMessage(i18n.splitRangesPlaceholder) });
          setBusy(null);
          return;
        }
      }
      const result = await window.electron.preview.pdfAction(request);
      setStatus({ ok: result.ok, message: result.message });
      if (result.ok) onDone();
    } catch (error) {
      setStatus({ ok: false, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="shrink-0 border-b border-border-primary bg-background-secondary/40 px-3 py-2">
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-text-secondary">
        <Droplets className="size-3.5" />
        {intl.formatMessage(i18n.pdfActions)}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={intl.formatMessage(i18n.watermarkPlaceholder)}
          className="h-7 min-w-0 flex-1 rounded-md border border-border-primary bg-background-primary px-2 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-border-info"
        />
        <Button
          size="sm"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void run('watermark')}
        >
          {busy === 'watermark'
            ? intl.formatMessage(i18n.working)
            : intl.formatMessage(i18n.watermarkApply)}
        </Button>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void run('split')}
          title={intl.formatMessage(i18n.split)}
        >
          <Scissors className="mr-1 size-3.5" />
          {busy === 'split' ? intl.formatMessage(i18n.working) : intl.formatMessage(i18n.split)}
        </Button>
        <label className="flex items-center gap-1 text-[11px] text-text-secondary">
          <input
            type="radio"
            checked={splitMode === 'every'}
            onChange={() => setSplitMode('every')}
          />
          {intl.formatMessage(i18n.splitEveryPage)}
        </label>
        <label className="flex items-center gap-1 text-[11px] text-text-secondary">
          <input
            type="radio"
            checked={splitMode === 'ranges'}
            onChange={() => setSplitMode('ranges')}
          />
          {intl.formatMessage(i18n.splitRanges)}
        </label>
        {splitMode === 'ranges' && (
          <input
            value={ranges}
            onChange={(event) => setRanges(event.target.value)}
            placeholder={intl.formatMessage(i18n.splitRangesPlaceholder)}
            className="h-6 w-28 rounded-md border border-border-primary bg-background-primary px-1.5 text-[11px] text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-border-info"
          />
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void run('merge')}
        >
          {busy === 'merge' ? intl.formatMessage(i18n.working) : intl.formatMessage(i18n.merge)}
        </Button>
      </div>

      {status && (
        <p
          className={cn(
            'mt-1.5 text-[11px]',
            status.ok ? 'text-text-success' : 'text-text-danger'
          )}
        >
          {status.message}
        </p>
      )}
    </div>
  );
}

const MAX_PREVIEW_TABS = 8;
const MAX_HIGHLIGHT_CHARS = 200_000;
const CODE_LINE_HEIGHT = 20;
const CODE_FONT_SIZE = 13;

/**
 * 独立的代码文件预览：不走 Markdown 管线，避免文件内容里的 ```
 * 击穿代码块；JSON 自动 pretty-print；超过阈值的超大文件跳过高亮。
 */
function CodeFilePreview({ text, language }: { text: string; language: string }) {
  const intl = useIntl();
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [query, setQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  let content = text;
  if (language === 'json') {
    try {
      content = JSON.stringify(JSON.parse(content), null, 2);
    } catch {
      // 不合法 JSON 保持原文
    }
  }
  const highlight = content.length <= MAX_HIGHLIGHT_CHARS;

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === '' || !highlight) return [];
    const found: number[] = [];
    content.split('\n').forEach((line, index) => {
      if (line.toLowerCase().includes(needle)) found.push(index + 1);
    });
    return found;
  }, [content, query, highlight]);

  const activeLine = matches.length > 0 ? matches[Math.min(matchIndex, matches.length - 1)] : undefined;

  useEffect(() => {
    setMatchIndex(0);
  }, [query]);

  useEffect(() => {
    if (activeLine === undefined) return;
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTo({
      top: Math.max(0, (activeLine - 3) * CODE_LINE_HEIGHT),
      behavior: 'smooth',
    });
  }, [activeLine]);

  const step = (delta: number) => {
    if (matches.length === 0) return;
    setMatchIndex((current) => (current + delta + matches.length) % matches.length);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      console.error('Failed to copy file content:', error);
    }
  };

  return (
    <div className="flex h-full w-full flex-col gap-2" dir="ltr">
      <div className="flex shrink-0 items-center gap-1.5">
        {highlight && (
          <>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  step(event.shiftKey ? -1 : 1);
                } else if (event.key === 'Escape') {
                  setQuery('');
                }
              }}
              placeholder={intl.formatMessage(i18n.findPlaceholder)}
              aria-label={intl.formatMessage(i18n.findPlaceholder)}
              className="h-7 min-w-0 flex-1 rounded-md border border-border-primary bg-background-secondary px-2 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-border-info"
            />
            {query.trim() !== '' && (
              <span className="shrink-0 text-[11px] tabular-nums text-text-tertiary">
                {matches.length === 0
                  ? intl.formatMessage(i18n.findNoResults)
                  : `${Math.min(matchIndex + 1, matches.length)}/${matches.length}`}
              </span>
            )}
            <button
              type="button"
              aria-label={intl.formatMessage(i18n.findPrevious)}
              title={intl.formatMessage(i18n.findPrevious)}
              disabled={matches.length === 0}
              onClick={() => step(-1)}
              className="grid size-7 shrink-0 place-items-center rounded-md text-text-secondary hover:bg-background-secondary hover:text-text-primary disabled:opacity-40"
            >
              <ChevronUp className="size-4" />
            </button>
            <button
              type="button"
              aria-label={intl.formatMessage(i18n.findNext)}
              title={intl.formatMessage(i18n.findNext)}
              disabled={matches.length === 0}
              onClick={() => step(1)}
              className="grid size-7 shrink-0 place-items-center rounded-md text-text-secondary hover:bg-background-secondary hover:text-text-primary disabled:opacity-40"
            >
              <ChevronDown className="size-4" />
            </button>
          </>
        )}
        <button
          type="button"
          aria-label={intl.formatMessage(i18n.toggleWrap)}
          title={intl.formatMessage(i18n.toggleWrap)}
          aria-pressed={wrap}
          onClick={() => setWrap((value) => !value)}
          className={cn(
            'grid size-7 shrink-0 place-items-center rounded-md hover:bg-background-secondary',
            wrap ? 'bg-background-secondary text-text-primary' : 'text-text-secondary hover:text-text-primary'
          )}
        >
          <WrapText className="size-4" />
        </button>
        <button
          type="button"
          aria-label={intl.formatMessage(i18n.copyFile)}
          title={intl.formatMessage(i18n.copyFile)}
          onClick={() => void copy()}
          className="grid size-7 shrink-0 place-items-center rounded-md text-text-secondary hover:bg-background-secondary hover:text-text-primary"
        >
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        </button>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto rounded-md">
        {highlight ? (
          <SyntaxHighlighter
            language={language}
            style={oneDark}
            PreTag="div"
            showLineNumbers
            wrapLines={matches.length > 0}
            wrapLongLines={wrap}
            lineProps={(lineNumber: number) => {
              if (lineNumber === activeLine) {
                return { style: { backgroundColor: 'rgba(250, 204, 21, 0.28)' } };
              }
              if (matches.includes(lineNumber)) {
                return { style: { backgroundColor: 'rgba(250, 204, 21, 0.12)' } };
              }
              return {};
            }}
            customStyle={{
              background: 'var(--code-block-background, #282c34)',
              margin: 0,
              width: '100%',
              maxWidth: '100%',
            }}
            codeTagProps={{
              style: {
                fontFamily: 'var(--font-mono)',
                fontSize: `${CODE_FONT_SIZE}px`,
                lineHeight: `${CODE_LINE_HEIGHT}px`,
                whiteSpace: wrap ? 'pre-wrap' : 'pre',
              },
            }}
          >
            {content}
          </SyntaxHighlighter>
        ) : (
          <pre
            className={cn(
              'bg-background-secondary px-3 py-2 text-xs text-text-primary',
              wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
            )}
            style={{ fontFamily: 'var(--font-mono)' }}
          >
            {content}
          </pre>
        )}
      </div>
    </div>
  );
}

const PDF_PAGE_SCALE = 1.5;

/**
 * 单页画布：滚动接近视口时才真正渲染，
 * 避免几百页的 PDF 一次性把画布和内存全占满。
 */
const PdfPageCanvas = memo(function PdfPageCanvas({
  doc,
  pageNumber,
  aspect,
}: {
  doc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  aspect: number;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const holder = holderRef.current;
    if (!holder) return undefined;
    if (typeof globalThis.IntersectionObserver === 'undefined') {
      setVisible(true);
      return undefined;
    }
    const observer = new globalThis.IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '800px 0px' }
    );
    observer.observe(holder);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return undefined;
    let cancelled = false;
    (async () => {
      const page = await doc.getPage(pageNumber);
      if (cancelled) return;
      const viewport = page.getViewport({ scale: PDF_PAGE_SCALE });
      const canvas = canvasRef.current;
      const context = canvas?.getContext('2d');
      if (!canvas || !context) return;
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: context, viewport, canvas }).promise;
    })().catch((error) => {
      if (!cancelled) {
        console.error('Failed to render PDF page:', error);
        setFailed(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [doc, pageNumber, visible]);

  return (
    <div
      ref={holderRef}
      className="w-full overflow-hidden rounded-md bg-background-secondary"
      style={{ aspectRatio: aspect }}
    >
      {visible && !failed && <canvas ref={canvasRef} className="block w-full" />}
    </div>
  );
});

export default function PreviewPanel() {
  const intl = useIntl();
  const { isOpen, setOpen } = usePreviewPanel();
  const [loading, setLoading] = useState(false);
  const [tabs, setTabs] = useState<PreviewData[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState(false);
  const [isWide, setIsWide] = useState(false);
  const userWide = useRef<boolean | null>(null);
  const lastRequest = useRef<{ path: string; base?: string } | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState(0);
  const [pdfAspect, setPdfAspect] = useState(1.414);
  const [htmlView, setHtmlView] = useState<'rendered' | 'code'>('rendered');
  const data = tabs.find((tab) => tab.path === activePath) ?? null;

  // 切到别的文件时回到渲染视图。
  useEffect(() => {
    setHtmlView('rendered');
  }, [activePath]);

  const loadPreview = useCallback(
    async (path: string, base?: string) => {
      lastRequest.current = { path, base };
      setOpen(true);
      setLoading(true);
      try {
        const result = await window.electron.preview.read(path, base);
        setTabs((prev) => {
          const index = prev.findIndex((tab) => tab.path === result.path);
          let next: PreviewData[];
          if (index >= 0) {
            next = [...prev];
            next[index] = result;
          } else {
            next = [...prev, result];
            if (next.length > MAX_PREVIEW_TABS) next.splice(0, next.length - MAX_PREVIEW_TABS);
          }
          setActivePath(result.path);
          return next;
        });
        setIsWide(
          userWide.current ??
            (result.kind === 'document' || result.kind === 'spreadsheet')
        );
      } catch (error) {
        const failed: PreviewData = {
          kind: 'error',
          path,
          message: error instanceof Error ? error.message : String(error),
        };
        setTabs((prev) => {
          const next = [...prev, failed];
          if (next.length > MAX_PREVIEW_TABS) next.splice(0, next.length - MAX_PREVIEW_TABS);
          setActivePath(failed.path);
          return next;
        });
      } finally {
        setLoading(false);
      }
    },
    [setOpen]
  );

  const closeTab = (path: string) => {
    setTabs((prev) => {
      const index = prev.findIndex((tab) => tab.path === path);
      if (index < 0) return prev;
      const next = prev.filter((_, i) => i !== index);
      setActivePath((current) => {
        if (current !== path) return current;
        const fallback = next[Math.max(0, index - 1)];
        return fallback ? fallback.path : null;
      });
      return next;
    });
  };

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; base?: string }>).detail;
      if (!detail?.path) return;
      void loadPreview(detail.path, detail.base);
    };
    window.addEventListener(PREVIEW_EVENT, handler);
    return () => window.removeEventListener(PREVIEW_EVENT, handler);
  }, [loadPreview]);

  useEffect(() => {
    if (!data || data.kind !== 'pdf' || !data.dataUrl) {
      setPdfDoc(null);
      setPdfPageCount(0);
      setPdfError(false);
      return undefined;
    }
    let cancelled = false;
    setPdfError(false);
    setPdfDoc(null);
    setPdfPageCount(0);

    (async () => {
      const pdf = await pdfjsLib.getDocument({ url: data.dataUrl }).promise;
      if (cancelled) return;
      const firstPage = await pdf.getPage(1);
      const viewport = firstPage.getViewport({ scale: PDF_PAGE_SCALE });
      if (cancelled) return;
      setPdfAspect(viewport.width / viewport.height);
      setPdfDoc(pdf);
      setPdfPageCount(pdf.numPages);
    })().catch((error) => {
      if (!cancelled) {
        console.error('Failed to render PDF:', error);
        setPdfError(true);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [data]);

  if (!isOpen) return null;

  const renderBody = () => {
    if (loading) return <p className="text-xs text-text-secondary">{intl.formatMessage(i18n.loading)}</p>;
    if (!data) {
      return (
        <div className="grid h-full place-items-center px-6 text-center text-xs text-text-secondary">
          {intl.formatMessage(i18n.empty)}
        </div>
      );
    }
    if (data.kind === 'binary' || data.kind === 'unsupported') {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
          <FileTypeIcon path={data.path} />
          <div className="max-w-full break-all text-sm font-medium text-text-primary">
            {baseName(data.path)}
          </div>
          <p className="text-xs text-text-secondary">
            {data.message ?? intl.formatMessage(i18n.binaryUnavailable)}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" onClick={() => void window.electron.preview.open(data.path)}>
              {intl.formatMessage(i18n.openInSystem)}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void window.electron.preview.showInFolder(data.path)}
            >
              {intl.formatMessage(i18n.openFolder)}
            </Button>
          </div>
        </div>
      );
    }
    if (data.kind === 'error' || data.kind === 'too-large') {
      return (
        <p className="text-xs text-text-secondary">
          {data.message ?? intl.formatMessage(i18n.unsupported)}
        </p>
      );
    }
    if (data.kind === 'image' && data.dataUrl) {
      return <img src={data.dataUrl} alt="" className="max-w-full rounded-md" />;
    }
    if (data.kind === 'pdf' && data.dataUrl) {
      if (pdfError) {
        return <p className="text-xs text-text-danger">{intl.formatMessage(i18n.pdfRenderFailed)}</p>;
      }
      if (!pdfDoc) {
        return <p className="text-xs text-text-secondary">{intl.formatMessage(i18n.loading)}</p>;
      }
      return (
        <div className="flex flex-col gap-3">
          {Array.from({ length: pdfPageCount }, (_, index) => (
            <PdfPageCanvas key={index + 1} doc={pdfDoc} pageNumber={index + 1} aspect={pdfAspect} />
          ))}
        </div>
      );
    }
    if (data.kind === 'spreadsheet' && data.dataUrl) {
      return <SpreadsheetPreview dataUrl={data.dataUrl} />;
    }
    if (data.kind === 'document' && data.dataUrl) {
      return <DocumentPreview dataUrl={data.dataUrl} />;
    }
    if (data.kind === 'html' && data.srcUrl) {
      if (htmlView === 'code' && data.text !== undefined) {
        return <CodeFilePreview text={data.text} language="html" />;
      }
      return (
        <iframe
          src={data.srcUrl}
          title={baseName(data.path)}
          className="h-full w-full border-0 bg-white"
        />
      );
    }
    if (data.kind === 'markdown' && data.text) {
      return (
        <PreviewBaseContext.Provider value={dirName(data.path)}>
          <MarkdownContent content={data.text} />
        </PreviewBaseContext.Provider>
      );
    }
    if (data.kind === 'code' && data.text !== undefined) {
      return <CodeFilePreview text={data.text} language={data.language || 'text'} />;
    }
    return null;
  };

  return (
    <aside
      className={cn(
        'relative z-30 flex h-full min-w-[320px] shrink-0 flex-col overflow-hidden border-l border-border-primary bg-background-primary',
        isWide ? 'w-[70%] max-w-[960px]' : 'w-[44%] max-w-[760px]'
      )}
    >
      <div className="flex h-9 shrink-0 items-end gap-1 border-b border-border-primary bg-background-secondary/40 pl-1.5 pr-2">
        <div className="flex min-w-0 flex-1 items-end gap-0.5 self-stretch overflow-x-auto">
          {tabs.length === 0 ? (
            <span className="flex items-center px-2 pb-1.5 text-[11px] text-text-tertiary">
              {intl.formatMessage(i18n.preview)}
            </span>
          ) : (
            tabs.map((tab) => (
              <div
                key={tab.path}
                className={cn(
                  'group flex h-7 min-w-0 shrink-0 items-center gap-1.5 rounded-t-md px-2 text-xs',
                  tab.path === activePath
                    ? 'bg-background-primary text-text-primary'
                    : 'text-text-secondary hover:bg-background-primary/60 hover:text-text-primary'
                )}
              >
                <FileTypeIcon path={tab.path} />
                <button
                  type="button"
                  className="max-w-[160px] truncate"
                  title={tab.path}
                  onClick={() => setActivePath(tab.path)}
                >
                  {baseName(tab.path)}
                </button>
                <button
                  type="button"
                  aria-label={intl.formatMessage(i18n.closePreview)}
                  title={intl.formatMessage(i18n.closePreview)}
                  className="grid size-4 shrink-0 place-items-center rounded hover:bg-background-tertiary hover:text-text-primary"
                  onClick={() => closeTab(tab.path)}
                >
                  <X className="size-3" />
                </button>
              </div>
            ))
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5 pb-0.5">
          <button
            type="button"
            aria-label={intl.formatMessage(isWide ? i18n.collapse : i18n.expand)}
            title={intl.formatMessage(isWide ? i18n.collapse : i18n.expand)}
            className="grid size-7 shrink-0 place-items-center rounded-md text-text-secondary hover:bg-background-tertiary hover:text-text-primary"
            onClick={() => {
              userWide.current = !isWide;
              setIsWide(!isWide);
            }}
          >
            {isWide ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </button>
          <button
            type="button"
            aria-label={intl.formatMessage(i18n.closePreview)}
            title={intl.formatMessage(i18n.closePreview)}
            className="grid size-7 shrink-0 place-items-center rounded-md text-text-secondary hover:bg-background-tertiary hover:text-text-primary"
            onClick={() => setOpen(false)}
          >
            <PanelRightClose className="size-4" />
          </button>
        </div>
      </div>

      {data ? (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border-primary px-3 py-1 text-[11px] text-text-secondary">
          <FolderOpen className="size-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate font-mono" title={data.path}>
            {dirName(data.path)}
          </span>
          {languageLabel(data) ? (
            <span className="shrink-0 text-[11px] text-text-tertiary">{languageLabel(data)}</span>
          ) : null}
          {data.kind === 'html' && data.text !== undefined ? (
            <span className="flex shrink-0 overflow-hidden rounded border border-border-primary">
              <button
                type="button"
                className={`px-1.5 py-0.5 text-[11px] transition-colors ${
                  htmlView === 'rendered'
                    ? 'bg-background-secondary text-text-primary'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
                onClick={() => setHtmlView('rendered')}
              >
                {intl.formatMessage(i18n.viewRendered)}
              </button>
              <button
                type="button"
                className={`px-1.5 py-0.5 text-[11px] transition-colors ${
                  htmlView === 'code'
                    ? 'bg-background-secondary text-text-primary'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
                onClick={() => setHtmlView('code')}
              >
                {intl.formatMessage(i18n.viewCode)}
              </button>
            </span>
          ) : null}
          <button
            type="button"
            aria-label={intl.formatMessage(i18n.refresh)}
            title={intl.formatMessage(i18n.refresh)}
            className="grid size-6 shrink-0 place-items-center rounded text-text-secondary hover:bg-background-secondary hover:text-text-primary disabled:opacity-40"
            disabled={!lastRequest.current}
            onClick={() => {
              const request = lastRequest.current;
              if (request) void loadPreview(request.path, request.base);
            }}
          >
            <RefreshCw className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={intl.formatMessage(i18n.openFolder)}
            title={intl.formatMessage(i18n.openFolder)}
            className="grid size-6 shrink-0 place-items-center rounded text-text-secondary hover:bg-background-secondary hover:text-text-primary disabled:opacity-40"
            disabled={!data}
            onClick={() => data && void window.electron.preview.showInFolder(data.path)}
          >
            <FolderOpen className="size-3.5" />
          </button>
        </div>
      ) : null}

      {data?.kind === 'pdf' ? (
        <PdfActions
          filePath={data.path}
          onDone={() => {
            const request = lastRequest.current;
            if (request) void loadPreview(request.path, request.base);
          }}
        />
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto p-4">{renderBody()}</div>
    </aside>
  );
}
