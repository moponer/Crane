import type { Pool } from 'pg'
import type { AppConfig } from '../config.js'
import type { ModelDefinition } from './catalog.js'
import type { ModelService } from './service.js'

/**
 * Consecutive failed probe rounds before a model is hidden from the catalog.
 * One blip (an upstream 5xx) must not take a model away from every account.
 */
export const MODEL_HEALTH_FAILURE_THRESHOLD = 3

const PROBE_TIMEOUT_MS = 30_000
const PROBE_CONCURRENCY = 4

export type ModelProbeOutcome = {
  modelId: string
  ok: boolean
  latencyMs: number
  error: string | null
}

export type ModelHealthSnapshot = {
  modelId: string
  ok: boolean
  latencyMs: number | null
  error: string | null
  consecutiveFailures: number
  checkedAt: string
}

export type ModelHealthRunResult = {
  checked: number
  failed: number
  autoDisabled: string[]
  outcomes: ModelProbeOutcome[]
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index]!)
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * Server-side model connectivity probe.
 *
 * The desktop's "推荐模型测速" only tells one user's client what is slow; the
 * server still hands every account the same catalog. This probe asks Magpie
 * for a 1-token completion from each enabled model, remembers the result, and
 * takes a model out of the catalog after enough consecutive failures so
 * accounts stop seeing it (state() and resolve() both filter on `enabled`).
 */
export class ModelHealthProbe {
  constructor(
    private readonly pool: Pool,
    private readonly models: ModelService,
    private readonly config: AppConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async probeModel(model: ModelDefinition): Promise<ModelProbeOutcome> {
    const started = Date.now()
    if (!this.config.magpieBaseUrl) {
      return { modelId: model.id, ok: false, latencyMs: 0, error: 'magpie not configured' }
    }
    try {
      const response = await this.fetchImpl(`${this.config.magpieBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: model.providerModel,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
          stream: false,
        }),
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      })
      const latencyMs = Date.now() - started
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        return { modelId: model.id, ok: false, latencyMs, error: `HTTP ${response.status}` }
      }
      const body = (await response.json().catch(() => undefined)) as { choices?: unknown } | undefined
      if (!body || !Array.isArray(body.choices)) {
        return { modelId: model.id, ok: false, latencyMs, error: 'invalid response' }
      }
      return { modelId: model.id, ok: true, latencyMs, error: null }
    } catch (error) {
      return {
        modelId: model.id,
        ok: false,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  private async previousFailures(modelId: string): Promise<number> {
    const result = await this.pool.query<{ consecutive_failures: number }>(
      'SELECT consecutive_failures FROM model_health WHERE model_id=$1',
      [modelId],
    )
    return Number(result.rows[0]?.consecutive_failures ?? 0)
  }

  private async record(outcome: ModelProbeOutcome, consecutiveFailures: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO model_health(model_id,ok,latency_ms,error,consecutive_failures,checked_at)
       VALUES($1,$2,$3,$4,$5,now())
       ON CONFLICT(model_id) DO UPDATE SET ok=EXCLUDED.ok, latency_ms=EXCLUDED.latency_ms,
         error=EXCLUDED.error, consecutive_failures=EXCLUDED.consecutive_failures, checked_at=now()`,
      [outcome.modelId, outcome.ok, outcome.latencyMs, outcome.error, consecutiveFailures],
    )
  }

  /** Probe every enabled model once; auto-disable any that keep failing. */
  async run(): Promise<ModelHealthRunResult> {
    const enabled = this.models.catalog.filter(model => model.enabled)
    if (!this.config.magpieBaseUrl || enabled.length === 0) {
      return { checked: 0, failed: 0, autoDisabled: [], outcomes: [] }
    }
    const outcomes = await mapWithConcurrency(enabled, PROBE_CONCURRENCY, model =>
      this.probeModel(model),
    )
    const failed = outcomes.filter(outcome => !outcome.ok).length
    // All models failing in the same round means the gateway/network is down,
    // not that every model is gone: don't count it against any one model.
    const gatewayDown = failed === enabled.length
    const autoDisabled: string[] = []

    for (const outcome of outcomes) {
      const previous = await this.previousFailures(outcome.modelId)
      const consecutive = outcome.ok ? 0 : previous + 1
      await this.record(outcome, consecutive)
      if (
        !outcome.ok &&
        !gatewayDown &&
        consecutive >= MODEL_HEALTH_FAILURE_THRESHOLD &&
        this.models.catalog.find(model => model.id === outcome.modelId)?.enabled
      ) {
        await this.models.setEnabled(outcome.modelId, false)
        autoDisabled.push(outcome.modelId)
        await this.pool
          .query(
            `INSERT INTO admin_audit(operator,action,detail) VALUES($1,$2,$3)`,
            [
              'system',
              'model.auto_disable',
              JSON.stringify({
                modelId: outcome.modelId,
                consecutiveFailures: consecutive,
                error: outcome.error,
              }),
            ],
          )
          .catch(() => undefined)
      }
    }

    return { checked: outcomes.length, failed, autoDisabled, outcomes }
  }

  async snapshot(): Promise<ModelHealthSnapshot[]> {
    const result = await this.pool.query(
      `SELECT model_id,ok,latency_ms,error,consecutive_failures,checked_at
       FROM model_health ORDER BY model_id`,
    )
    return result.rows.map(row => ({
      modelId: String(row.model_id),
      ok: Boolean(row.ok),
      latencyMs: row.latency_ms === null ? null : Number(row.latency_ms),
      error: row.error === null ? null : String(row.error),
      consecutiveFailures: Number(row.consecutive_failures ?? 0),
      checkedAt: new Date(row.checked_at).toISOString(),
    }))
  }

  /** Re-enabling a model by hand gives it a fresh failure count. */
  async resetFailures(modelId: string): Promise<void> {
    await this.pool.query('UPDATE model_health SET consecutive_failures=0 WHERE model_id=$1', [modelId])
  }
}
