import { useEffect, useRef, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import MarkdownContent from './MarkdownContent';
import { defineMessages, useIntl } from '../i18n';

const i18n = defineMessages({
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

export default function PreviewPanel() {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<PreviewData | null>(null);
  const pdfHostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; base?: string }>).detail;
      if (!detail?.path) return;
      setOpen(true);
      setLoading(true);
      setData(null);
      window.electron.preview
        .read(detail.path, detail.base)
        .then((result) => {
          setData(result);
          setLoading(false);
        })
        .catch((error) => {
          setData({ kind: 'error', path: detail.path ?? '', message: String(error) });
          setLoading(false);
        });
    };
    window.addEventListener(PREVIEW_EVENT, handler);
    return () => window.removeEventListener(PREVIEW_EVENT, handler);
  }, []);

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

  if (!open) return null;

  const renderBody = () => {
    if (loading) return <p className="text-xs text-text-secondary">{intl.formatMessage(i18n.loading)}</p>;
    if (!data) return null;
    if (data.kind === 'error' || data.kind === 'unsupported' || data.kind === 'too-large') {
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
      return <MarkdownContent content={'```' + language + '\\n' + data.text + '\\n```'} />;
    }
    return null;
  };

  return (
    <aside className="relative z-30 flex h-full w-[44%] min-w-[320px] max-w-[760px] shrink-0 flex-col overflow-hidden border-l border-border-primary bg-background-primary">
      <header className="flex shrink-0 items-center gap-2 border-b border-border-primary px-4 py-2">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-text-secondary" title={data?.path}>
          {data?.path ?? ''}
        </span>
        <button
          type="button"
          aria-label={intl.formatMessage(i18n.openInSystem)}
          title={intl.formatMessage(i18n.openInSystem)}
          className="grid size-7 place-items-center rounded-md text-text-secondary hover:bg-background-secondary hover:text-text-primary"
          onClick={() => data && window.electron.preview.open(data.path)}
        >
          <ExternalLink className="size-4" />
        </button>
        <button
          type="button"
          aria-label={intl.formatMessage(i18n.closePreview)}
          title={intl.formatMessage(i18n.closePreview)}
          className="grid size-7 place-items-center rounded-md text-text-secondary hover:bg-background-secondary hover:text-text-primary"
          onClick={() => setOpen(false)}
        >
          <X className="size-4" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-4">{renderBody()}</div>
    </aside>
  );
}
