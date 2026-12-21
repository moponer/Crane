import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Gauge, RefreshCw, Trophy } from 'lucide-react';
import { ACCOUNT_PROVIDER_NAME } from '../../../accountProvider';
import { acpProbeProviderModel } from '../../../acp/providers';
import { defineMessages, useIntl } from '../../../i18n';
import type { ProviderDetails } from '../../../types/providers';
import { isProviderConfigured } from '../../../utils/providers';
import { Button } from '../../ui/button';
import { useModelAndProvider } from '../../ModelAndProviderContext';
import type Model from './modelInterface';
import { fetchModelsForProviders } from './modelInterface';

const i18n = defineMessages({
  title: { id: 'modelRecommendation.title', defaultMessage: 'Recommended models' },
  description: {
    id: 'modelRecommendation.description',
    defaultMessage: 'Run a quick response test across available models and sort them by speed.',
  },
  intro: {
    id: 'modelRecommendation.intro',
    defaultMessage:
      'Speed-test models to see response status and latency. Speed testing sends one tiny request to each model and may cost a few tokens.',
  },
  start: { id: 'modelRecommendation.start', defaultMessage: 'Start speed test' },
  rerun: { id: 'modelRecommendation.rerun', defaultMessage: 'Test again' },
  testing: { id: 'modelRecommendation.testing', defaultMessage: 'Testing {done}/{total}…' },
  candidates: { id: 'modelRecommendation.candidates', defaultMessage: '{count} models' },
  loading: { id: 'modelRecommendation.loading', defaultMessage: 'Loading models…' },
  empty: { id: 'modelRecommendation.empty', defaultMessage: 'No configured models to test' },
  available: { id: 'modelRecommendation.available', defaultMessage: 'Available' },
  unavailable: { id: 'modelRecommendation.unavailable', defaultMessage: 'Unavailable' },
  pending: { id: 'modelRecommendation.pending', defaultMessage: 'Pending' },
  latency: { id: 'modelRecommendation.latency', defaultMessage: '{ms} ms' },
  firstToken: { id: 'modelRecommendation.firstToken', defaultMessage: 'first token {ms} ms' },
  use: { id: 'modelRecommendation.use', defaultMessage: 'Use' },
  inUse: { id: 'modelRecommendation.inUse', defaultMessage: 'In use' },
  topRecommendation: { id: 'modelRecommendation.topRecommendation', defaultMessage: 'Recommended' },
  sourceLabel: { id: 'modelRecommendation.sourceLabel', defaultMessage: 'Source' },
  sourceAccount: { id: 'modelRecommendation.sourceAccount', defaultMessage: 'Account' },
  sourceCustom: { id: 'modelRecommendation.sourceCustom', defaultMessage: 'Custom' },
  sourceLocal: { id: 'modelRecommendation.sourceLocal', defaultMessage: 'Local gateway' },
  sourceBuiltin: { id: 'modelRecommendation.sourceBuiltin', defaultMessage: 'Built-in' },
  summary: {
    id: 'modelRecommendation.summary',
    defaultMessage: '{ok} available · {failed} unavailable',
  },
});

export type ModelSource = 'account' | 'custom' | 'local' | 'builtin';

export function classifyModelSource(provider: ProviderDetails): ModelSource {
  if (provider.metadata.display_name === ACCOUNT_PROVIDER_NAME) return 'account';
  if (
    provider.name === 'local' ||
    provider.name === 'magpie' ||
    provider.metadata.display_name.includes('本地网关')
  ) {
    return 'local';
  }
  if (provider.provider_type === 'Custom') return 'custom';
  return 'builtin';
}

type ProbeState = 'pending' | 'ok' | 'error';

interface Candidate {
  key: string;
  provider: string;
  providerName: string;
  model: string;
  source: ModelSource;
}

interface ProbeRow extends Candidate {
  state: ProbeState;
  elapsedMs?: number;
  timeToFirstTokenMs?: number | null;
  error?: string | null;
}

const MAX_CONCURRENCY = 4;

function sortRows(rows: ProbeRow[]): ProbeRow[] {
  const rank = (row: ProbeRow) => (row.state === 'ok' ? 0 : row.state === 'error' ? 2 : 1);
  return [...rows].sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.state === 'ok' && b.state === 'ok') {
      return (a.elapsedMs ?? Number.MAX_SAFE_INTEGER) - (b.elapsedMs ?? Number.MAX_SAFE_INTEGER);
    }
    return a.model.localeCompare(b.model);
  });
}

export default function ModelRecommendation({ providers }: { providers: ProviderDetails[] }) {
  const intl = useIntl();
  const { changeModel, currentModel, currentProvider } = useModelAndProvider();
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [rows, setRows] = useState<ProbeRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [appliedKey, setAppliedKey] = useState<string | null>(null);
  const runId = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setRows(null);
    void (async () => {
      try {
        const configured = providers.filter(isProviderConfigured);
        const results = await fetchModelsForProviders(configured);
        if (cancelled) return;
        const next: Candidate[] = [];
        for (const result of results) {
          if (!result.models) continue;
          const source = classifyModelSource(result.provider);
          const providerName = result.provider.metadata.display_name || result.provider.name;
          for (const candidate of result.models) {
            if (candidate.name === 'custom') continue;
            next.push({
              key: `${result.provider.name}:${candidate.name}`,
              provider: result.provider.name,
              providerName,
              model: candidate.name,
              source,
            });
          }
        }
        setCandidates(next);
      } catch (error) {
        console.error('Failed to load model candidates:', error);
        if (!cancelled) setCandidates([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [providers]);

  const sourceLabel = useCallback(
    (source: ModelSource) =>
      intl.formatMessage(
        source === 'account'
          ? i18n.sourceAccount
          : source === 'custom'
            ? i18n.sourceCustom
            : source === 'local'
              ? i18n.sourceLocal
              : i18n.sourceBuiltin
      ),
    [intl]
  );

  const runTest = useCallback(async () => {
    if (running || candidates.length === 0) return;
    const id = ++runId.current;
    const initial: ProbeRow[] = candidates.map((candidate) => ({
      ...candidate,
      state: 'pending',
    }));
    setRows(initial);
    setRunning(true);
    setProgress({ done: 0, total: initial.length });
    setAppliedKey(null);

    const queue = [...initial];
    let done = 0;
    const runOne = async (row: ProbeRow) => {
      let patch: Partial<ProbeRow>;
      try {
        const result = await acpProbeProviderModel(row.provider, row.model);
        if (runId.current !== id) return;
        patch = result.ok
          ? {
              state: 'ok',
              elapsedMs: result.elapsedMs,
              timeToFirstTokenMs: result.timeToFirstTokenMs ?? null,
            }
          : { state: 'error', elapsedMs: result.elapsedMs, error: result.error ?? 'Failed' };
      } catch (error) {
        patch = {
          state: 'error',
          error: error instanceof Error ? error.message : String(error),
        };
      }
      if (runId.current !== id) return;
      setRows((prev) =>
        prev ? prev.map((item) => (item.key === row.key ? { ...item, ...patch } : item)) : prev
      );
      done += 1;
      setProgress({ done, total: initial.length });
    };

    await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENCY, queue.length) }, async () => {
        while (runId.current === id) {
          const next = queue.shift();
          if (!next) return;
          await runOne(next);
        }
      })
    );
    if (runId.current === id) {
      setRunning(false);
      setRows((prev) => (prev ? sortRows(prev) : prev));
    }
  }, [running, candidates]);

  const sortedRows = useMemo(() => (rows ? sortRows(rows) : []), [rows]);
  const okCount = sortedRows.filter((row) => row.state === 'ok').length;
  const failCount = sortedRows.filter((row) => row.state === 'error').length;
  const topRow = sortedRows[0]?.state === 'ok' ? sortedRows[0] : null;

  const applyModel = useCallback(
    async (row: ProbeRow) => {
      const model: Model = {
        name: row.model,
        provider: row.provider,
        subtext: row.providerName,
      };
      const success = await changeModel(null, model);
      if (success) setAppliedKey(row.key);
    },
    [changeModel]
  );

  return (
    <div
      className="rounded-xl border border-border-primary bg-background-secondary/40 p-5"
      data-testid="model-recommendation"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-text-secondary">
            <Gauge className="h-3.5 w-3.5" />
            {intl.formatMessage(i18n.title)}
          </p>
          <p className="mt-1 text-sm text-text-secondary">{intl.formatMessage(i18n.description)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!loading && (
            <span className="text-xs text-text-secondary">
              {intl.formatMessage(i18n.candidates, { count: candidates.length })}
            </span>
          )}
          <Button
            size="sm"
            variant={rows ? 'outline' : 'default'}
            disabled={running || loading || candidates.length === 0}
            onClick={() => void runTest()}
          >
            <RefreshCw className={running ? 'animate-spin' : undefined} />
            {running
              ? intl.formatMessage(i18n.testing, { done: progress.done, total: progress.total })
              : intl.formatMessage(rows ? i18n.rerun : i18n.start)}
          </Button>
        </div>
      </div>

      {loading ? (
        <p className="mt-3 text-sm text-text-secondary">{intl.formatMessage(i18n.loading)}</p>
      ) : candidates.length === 0 ? (
        <p className="mt-3 text-sm text-text-secondary">{intl.formatMessage(i18n.empty)}</p>
      ) : rows === null ? (
        <p className="mt-3 text-xs leading-relaxed text-text-secondary">
          {intl.formatMessage(i18n.intro)}
        </p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
            <span>{intl.formatMessage(i18n.summary, { ok: okCount, failed: failCount })}</span>
            {topRow && (
              <span className="inline-flex items-center gap-1 font-medium text-text-success">
                <Trophy className="h-3.5 w-3.5" />
                {intl.formatMessage(i18n.topRecommendation)}: {topRow.model} ·{' '}
                {intl.formatMessage(i18n.latency, { ms: topRow.elapsedMs ?? 0 })}
              </span>
            )}
          </div>
          <div className="mt-2 max-h-72 space-y-1 overflow-y-auto">
            {sortedRows.map((row, index) => {
              const isUsing =
                row.key === appliedKey ||
                (row.provider === currentProvider && row.model === currentModel);
              return (
                <div
                  key={row.key}
                  className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-sm hover:bg-background-secondary/60"
                  data-testid={`recommendation-row-${row.key}`}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="w-5 shrink-0 text-right text-[11px] tabular-nums text-text-secondary">
                      {row.state === 'ok' ? index + 1 : '–'}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-text-primary">{row.model}</span>
                        {row.state === 'ok' && index === 0 && (
                          <span className="shrink-0 rounded-full bg-background-success/12 px-1.5 py-0.5 text-[10px] font-medium text-text-success">
                            {intl.formatMessage(i18n.topRecommendation)}
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-1.5 text-xs text-text-secondary">
                        <span className="truncate">{row.providerName}</span>
                        <span className="shrink-0 rounded-full bg-background-tertiary px-1.5 py-0.5 text-[10px] text-text-secondary">
                          {sourceLabel(row.source)}
                        </span>
                      </span>
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2 text-xs">
                    {row.state === 'pending' ? (
                      <span className="text-text-secondary">{intl.formatMessage(i18n.pending)}</span>
                    ) : row.state === 'ok' ? (
                      <span className="flex items-center gap-1.5">
                        <span className="rounded-full bg-background-success/12 px-1.5 py-0.5 text-[10px] font-medium text-text-success">
                          {intl.formatMessage(i18n.available)}
                        </span>
                        <span className="tabular-nums text-text-secondary">
                          {intl.formatMessage(i18n.latency, { ms: row.elapsedMs ?? 0 })}
                        </span>
                        {row.timeToFirstTokenMs != null && (
                          <span className="tabular-nums text-text-secondary/80">
                            {intl.formatMessage(i18n.firstToken, { ms: row.timeToFirstTokenMs })}
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="flex max-w-[320px] items-center gap-1.5">
                        <span className="shrink-0 rounded-full bg-background-danger/10 px-1.5 py-0.5 text-[10px] font-medium text-text-danger">
                          {intl.formatMessage(i18n.unavailable)}
                        </span>
                        <span className="truncate text-text-secondary" title={row.error ?? ''}>
                          {row.error}
                        </span>
                      </span>
                    )}
                    {row.state === 'ok' && (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={isUsing}
                        onClick={() => void applyModel(row)}
                      >
                        {intl.formatMessage(isUsing ? i18n.inUse : i18n.use)}
                      </Button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
