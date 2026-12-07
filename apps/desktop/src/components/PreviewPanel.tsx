import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  Maximize2,
  Minimize2,
  PanelRightClose,
  RefreshCw,
  X,
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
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
  const language = data.language?.trim();
  return language ? language.toUpperCase() : '';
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
        isWide ? 'w-[60%] max-w-[960px]' : 'w-[44%] max-w-[760px]'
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

      <div className="min-h-0 flex-1 overflow-auto p-4">{renderBody()}</div>
    </aside>
  );
}
