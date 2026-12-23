import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ListTodo, Loader2 } from 'lucide-react';
import type { BackgroundJobView } from '@aaif/goose-acp-client';
import { defineMessages, useIntl } from '../i18n';
import { cn } from '../utils';
import { acpKillBackgroundJob, acpListBackgroundJobs } from '../acp/backgroundJobs';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';

const i18n = defineMessages({
  title: {
    id: 'backgroundJobsPanel.title',
    defaultMessage: 'Background jobs',
  },
  running: {
    id: 'backgroundJobsPanel.running',
    defaultMessage: '{count} running',
  },
  stop: {
    id: 'backgroundJobsPanel.stop',
    defaultMessage: 'Stop',
  },
  showOutput: {
    id: 'backgroundJobsPanel.showOutput',
    defaultMessage: 'Show output',
  },
  hideOutput: {
    id: 'backgroundJobsPanel.hideOutput',
    defaultMessage: 'Hide output',
  },
});

const BACKGROUND_JOBS_UPDATED_EVENT = 'goose:background-jobs-updated';

function isActive(job: BackgroundJobView): boolean {
  return job.status === 'running' || job.status === 'stopping';
}

function statusClass(job: BackgroundJobView): string {
  if (job.status === 'running' || job.status === 'stopping') return 'text-text-info';
  if (job.status === 'failed') return 'text-text-danger';
  return 'text-text-secondary';
}

/**
 * An icon-only button that opens the background jobs card. The card is not
 * rendered inline (it used to occupy a strip above the composer for the whole
 * time jobs existed); it only exists while the dialog is open.
 */
export default function BackgroundJobsPanel({
  sessionId,
  active = true,
}: {
  sessionId: string;
  active?: boolean;
}) {
  const intl = useIntl();
  const [jobs, setJobs] = useState<BackgroundJobView[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setJobs(await acpListBackgroundJobs(sessionId));
    } catch {
      // ACP is not connected yet; the next poll retries.
    }
  }, [sessionId]);

  useEffect(() => {
    if (!active) return undefined;
    void refresh();
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId: string; jobs: BackgroundJobView[] }>).detail;
      if (detail?.sessionId === sessionId) setJobs(detail.jobs);
    };
    window.addEventListener(BACKGROUND_JOBS_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(BACKGROUND_JOBS_UPDATED_EVENT, onUpdated);
  }, [active, refresh, sessionId]);

  if (jobs.length === 0) return null;

  const runningCount = jobs.filter(isActive).length;

  return (
    <>
      <div className="mx-6 mb-1 flex shrink-0 justify-end">
        <button
          type="button"
          aria-label={intl.formatMessage(i18n.title)}
          title={intl.formatMessage(i18n.title)}
          onClick={() => setOpen(true)}
          className="relative flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-background-secondary hover:text-text-primary"
        >
          <ListTodo className="size-4" />
          {runningCount > 0 ? (
            <span className="absolute -right-0.5 -top-0.5 grid size-4 place-items-center rounded-full bg-background-info text-[10px] font-medium text-text-inverse">
              {runningCount}
            </span>
          ) : null}
        </button>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[70vh] flex-col sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {intl.formatMessage(i18n.title)}
              {runningCount > 0 ? (
                <span className="text-xs font-normal text-text-tertiary">
                  {intl.formatMessage(i18n.running, { count: runningCount })}
                </span>
              ) : null}
            </DialogTitle>
          </DialogHeader>
          <div className="min-h-0 flex-1 space-y-0.5 overflow-auto">
            {jobs.map((job) => {
              const expanded = expandedId === job.id;
              return (
                <div key={job.id} className="rounded-md bg-background-secondary/60">
                  <div className="flex items-center gap-2 px-2 py-1 text-xs">
                    {isActive(job) ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin text-text-info" />
                    ) : (
                      <span className="size-3.5 shrink-0 text-center">•</span>
                    )}
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate text-left text-text-primary"
                      title={job.label}
                      onClick={() => setExpandedId(expanded ? null : job.id)}
                    >
                      {job.label}
                    </button>
                    <span className={cn('shrink-0 text-[11px]', statusClass(job))}>
                      {job.status}
                    </span>
                    {isActive(job) ? (
                      <button
                        type="button"
                        className="shrink-0 rounded px-1 text-[11px] text-text-tertiary hover:bg-background-tertiary hover:text-text-primary"
                        disabled={stopping === job.id}
                        onClick={() => {
                          setStopping(job.id);
                          void acpKillBackgroundJob(sessionId, job.id)
                            .catch(() => undefined)
                            .finally(() => setStopping(null));
                        }}
                      >
                        {intl.formatMessage(i18n.stop)}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      aria-label={intl.formatMessage(expanded ? i18n.hideOutput : i18n.showOutput)}
                      className="shrink-0 text-text-tertiary"
                      onClick={() => setExpandedId(expanded ? null : job.id)}
                    >
                      <ChevronDown
                        className={cn('size-3.5 transition-transform', expanded && 'rotate-180')}
                      />
                    </button>
                  </div>
                  {expanded ? (
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words px-4 pb-2 font-mono text-[11px] text-text-secondary">
                      {job.outputPreview || '(no output yet)'}
                    </pre>
                  ) : null}
                </div>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
