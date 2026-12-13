import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Droplets,
  FolderOpen,
  Maximize2,
  Minimize2,
  PanelRightClose,
  RefreshCw,
  Scissors,
  X,
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { WorkBook } from 'xlsx';
import MarkdownContent from './MarkdownContent';
import { FileTypeIcon } from './ui/file-change';
import { Button } from './ui/button';
import { defineMessages, useIntl } from '../i18n';
import { cn } from '../utils';
import { usePreviewPanel } from '../contexts/PreviewPanelContext';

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
});

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

interface PreviewData {
  kind: string;
  path: string;
  text?: string;
  dataUrl?: string;
  language?: string;
  message?: string;
}

const PREVIEW_EVENT = 'crane:preview-file';

function baseName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

function languageLabel(data: PreviewData): string {
  if (data.kind === 'markdown') return 'Markdown';
  if (data.kind === 'image') return 'Image';
  if (data.kind === 'pdf') return 'PDF';
  if (data.kind === 'spreadsheet') return 'Spreadsheet';
  if (data.kind === 'document') return 'Document';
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
type SheetTable = { name: string; rows: SheetCell[][]; columnCount: number };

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
          const columnCount = Math.min(
            raw.reduce(
              (max, row) => Math.max(max, Array.isArray(row) ? row.length : 0),
              0
            ),
            MAX_SHEET_COLUMNS
          );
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
          return { name, rows: cells, columnCount };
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

export default function PreviewPanel() {
  const intl = useIntl();
  const { isOpen, setOpen } = usePreviewPanel();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<PreviewData | null>(null);
  const [isWide, setIsWide] = useState(false);
  const lastRequest = useRef<{ path: string; base?: string } | null>(null);
  const pdfHostRef = useRef<HTMLDivElement>(null);

  const loadPreview = useCallback(
    async (path: string, base?: string) => {
      lastRequest.current = { path, base };
      setOpen(true);
      setLoading(true);
      setData(null);
      try {
        const result = await window.electron.preview.read(path, base);
        setData(result);
        if (result.kind === 'document' || result.kind === 'spreadsheet') {
          setIsWide(true);
        }
      } catch (error) {
        setData({ kind: 'error', path, message: String(error) });
      } finally {
        setLoading(false);
      }
    },
    [setOpen]
  );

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
    if (!data || data.kind !== 'pdf' || !data.dataUrl || !pdfHostRef.current) return undefined;
    const host = pdfHostRef.current;
    host.innerHTML = '';
    let cancelled = false;

    (async () => {
      const pdf = await pdfjsLib.getDocument({ url: data.dataUrl }).promise;
      for (let pageNumber = 1; pageNumber <= pdf.numPages && !cancelled; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1.5 });
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) break;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.className = 'mb-3 w-full rounded-md bg-background-secondary';
        host.appendChild(canvas);
        await page.render({ canvasContext: context, viewport, canvas }).promise;
      }
    })().catch(() => {});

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
      return <div ref={pdfHostRef} />;
    }
    if (data.kind === 'spreadsheet' && data.dataUrl) {
      return <SpreadsheetPreview dataUrl={data.dataUrl} />;
    }
    if (data.kind === 'document' && data.dataUrl) {
      return <DocumentPreview dataUrl={data.dataUrl} />;
    }
    if (data.kind === 'markdown' && data.text) {
      return <MarkdownContent content={data.text} />;
    }
    if (data.kind === 'code' && data.text !== undefined) {
      const language = (data.language || 'text').replace(/[^a-z0-9]/gi, '') || 'text';
      return <MarkdownContent content={'```' + language + '\n' + data.text + '\n```'} />;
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
      <header className="flex shrink-0 items-center gap-1 border-b border-border-primary px-2 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md bg-background-secondary px-2 py-1">
          {data ? (
            <FileTypeIcon path={data.path} />
          ) : (
            <span className="grid size-[18px] shrink-0 place-items-center rounded-[4px] bg-background-tertiary font-mono text-[9px] font-bold text-text-secondary">
              PV
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-xs text-text-primary">
            {data ? baseName(data.path) : intl.formatMessage(i18n.preview)}
          </span>
          <button
            type="button"
            aria-label={intl.formatMessage(i18n.closePreview)}
            title={intl.formatMessage(i18n.closePreview)}
            className="grid size-5 shrink-0 place-items-center rounded text-text-tertiary hover:bg-background-tertiary hover:text-text-primary"
            onClick={() => setOpen(false)}
          >
            <X className="size-3.5" />
          </button>
        </div>
        <button
          type="button"
          aria-label={intl.formatMessage(isWide ? i18n.collapse : i18n.expand)}
          title={intl.formatMessage(isWide ? i18n.collapse : i18n.expand)}
          className="grid size-7 shrink-0 place-items-center rounded-md text-text-secondary hover:bg-background-secondary hover:text-text-primary"
          onClick={() => setIsWide((wide) => !wide)}
        >
          {isWide ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
        </button>
        <button
          type="button"
          aria-label={intl.formatMessage(i18n.closePreview)}
          title={intl.formatMessage(i18n.closePreview)}
          className="grid size-7 shrink-0 place-items-center rounded-md text-text-secondary hover:bg-background-secondary hover:text-text-primary"
          onClick={() => setOpen(false)}
        >
          <PanelRightClose className="size-4" />
        </button>
      </header>

      <div className="flex shrink-0 items-center gap-2 border-b border-border-primary px-3 py-1 text-[11px] text-text-secondary">
        <span className="min-w-0 flex-1 truncate font-mono" title={data?.path}>
          {data?.path ?? ''}
        </span>
        {data ? <span className="shrink-0">{languageLabel(data)}</span> : null}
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
