import type { Pool } from 'pg'
import type { AppConfig } from '../config.js'
import { ApiError } from '../errors.js'
import { loadModelCatalog, modelDefinitionSchema, type ModelDefinition } from './catalog.js'
import { renameSync, writeFileSync } from 'node:fs'
import type { WalletService } from '../wallet/service.js'

export type Usage = {
  promptTokens: number
  completionTokens: number
  cachedTokens: number
  totalTokens: number
}

export class ModelService {
  readonly catalog: ModelDefinition[]
  readonly configured: boolean

  constructor(
    private readonly pool: Pool,
    private readonly config: AppConfig,
    catalog?: ModelDefinition[],
    private readonly wallet?: WalletService,
  ) {
    this.catalog = catalog ?? loadModelCatalog(config.modelCatalogFile)
    // 对话只用账号自己签发的 key；没有 Magpie 管理凭据就无法签发。
    this.configured = Boolean(config.magpieBaseUrl && config.magpieWebKey)
  }

  private publicModel(model: ModelDefinition) {
    return {
      id: model.id,
      name: model.name,
      vendor: model.vendor,
      description: model.description,
      free: model.free,
      contextWindow: model.contextWindow,
      capabilities: model.capabilities,
      pricing: {
        inputMicrosPerMillion: model.inputPriceMicrosPerMillion,
        outputMicrosPerMillion: model.outputPriceMicrosPerMillion,
      },
    }
  }

  async state(accountId: string) {
    const enabled = this.catalog.filter(model => model.enabled)
    const settings = await this.settings(accountId)
    const used = await this.tokensUsedToday(accountId)
    const dailyTokens = await this.dailyFreeTokens(accountId)
    const wallet = await this.walletSnapshot(accountId)
    const defaultModelId = enabled.some(model => model.id === settings.default_model_id)
      ? settings.default_model_id
      : enabled[0]?.id ?? null
    return {
      configured: this.configured && enabled.length > 0,
      defaultModelId,
      allowPaid: settings.allow_paid,
      freeQuota: { dailyTokens, usedTokens: used, remainingTokens: Math.max(0, dailyTokens - used) },
      wallet,
      items: enabled.map(model => ({
        ...this.publicModel(model),
        // 让客户端在选模型时就知道能不能用，而不是发出去才失败。
        available: model.free
          ? Math.max(0, dailyTokens - used) > 0
          : wallet.availableMicros > 0,
      })),
    }
  }

  private async walletSnapshot(accountId: string) {
    if (!this.wallet) return { balanceMicros: 0, frozenMicros: 0, availableMicros: 0, currency: 'CNY' as const }
    return this.wallet.snapshot(accountId)
  }

  /** 每日免费额度：账户覆盖优先，否则用全局默认。 */
  async dailyFreeTokens(accountId: string): Promise<number> {
    const result = await this.pool.query('SELECT daily_free_tokens FROM account_model_settings WHERE account_id=$1', [accountId])
    const override = result.rows[0]?.daily_free_tokens
    return override === null || override === undefined ? this.config.freeDailyTokenQuota : Number(override)
  }

  private async settings(accountId: string): Promise<{ default_model_id: string | null; allow_paid: boolean }> {
    const result = await this.pool.query('SELECT default_model_id,allow_paid FROM account_model_settings WHERE account_id=$1', [accountId])
    // 没有设置行时按"允许付费"处理：付费能力应由余额决定（resolve 会检查余额），
    // 而不是由一个隐藏开关决定，否则充值后仍然无法使用付费模型。
    return result.rows[0] ?? { default_model_id: null, allow_paid: true }
  }

  async updateSettings(accountId: string, defaultModelId: string | null, allowPaid: boolean) {
    if (defaultModelId !== null && !this.catalog.some(model => model.enabled && model.id === defaultModelId)) {
      throw new ApiError('MODEL_NOT_FOUND', 404)
    }
    await this.pool.query(`INSERT INTO account_model_settings(account_id,default_model_id,allow_paid)
      VALUES($1,$2,$3) ON CONFLICT(account_id) DO UPDATE SET default_model_id=EXCLUDED.default_model_id,
      allow_paid=EXCLUDED.allow_paid,updated_at=now()`, [accountId, defaultModelId, allowPaid])
    return this.state(accountId)
  }

  async resolve(accountId: string, modelId: string | undefined, estimatedCompletionTokens = 0): Promise<ModelDefinition> {
    if (!this.configured) throw new ApiError('MODEL_ROUTER_NOT_CONFIGURED', 503, true)
    const state = await this.state(accountId)
    const selectedId = modelId || state.defaultModelId
    const model = this.catalog.find(item => item.enabled && item.id === selectedId)
    if (!model) throw new ApiError('MODEL_NOT_FOUND', 404)
    if (!model.free) {
      if (!state.allowPaid) throw new ApiError('PAID_MODEL_NOT_ENABLED', 403)
      // 预估成本用 max_tokens 兜底，避免长输出透支。
      const estimate = this.estimateCostMicros(model, 0, estimatedCompletionTokens)
      if (state.wallet.availableMicros <= 0 || state.wallet.availableMicros < estimate) {
        // 同时给微元（精确）和元（直接展示），端上不必自己做除法。
        throw new ApiError('INSUFFICIENT_BALANCE', 402, false, {
          requiredMicros: estimate,
          balanceMicros: state.wallet.balanceMicros,
          availableMicros: state.wallet.availableMicros,
          requiredYuan: estimate / 1_000_000,
          balanceYuan: state.wallet.balanceMicros / 1_000_000,
          availableYuan: state.wallet.availableMicros / 1_000_000,
          currency: state.wallet.currency,
        })
      }
      return model
    }
    if (state.freeQuota.remainingTokens <= 0) throw new ApiError('FREE_QUOTA_EXHAUSTED', 429)
    return model
  }

  /** 与计费公式保持一致，供预扣与展示复用。 */
  estimateCostMicros(model: ModelDefinition, promptTokens: number, completionTokens: number): number {
    if (model.free) return 0
    return Math.ceil(
      (promptTokens * model.inputPriceMicrosPerMillion + completionTokens * model.outputPriceMicrosPerMillion) / 1_000_000,
    )
  }

  /**
   * 每日免费额度的归属日期。
   *
   * 用 UTC 零点会让中国用户在早上 8 点重置，不是自然日。
   * 这里固定按 Asia/Shanghai（UTC+8）切分，与产品面向的用户一致；
   * 若将来要多时区，需要把账户时区存进 `account_model_settings`。
   */
  private quotaDate(): string {
    const now = new Date()
    const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000)
    return shifted.toISOString().slice(0, 10)
  }

  /**
   * 调用前预扣：付费模型按 (prompt + max_tokens) 冻结。
   * 免费模型不预扣，返回 0。
   */
  async reserveFor(requestId: string, accountId: string, model: ModelDefinition, promptTokens: number, maxTokens: number): Promise<number> {
    if (model.free || !this.wallet) return 0
    const amount = this.estimateCostMicros(model, promptTokens, maxTokens)
    return this.wallet.reserve(accountId, requestId, amount)
  }

  async startUsage(requestId: string, accountId: string, model: ModelDefinition): Promise<void> {
    await this.pool.query(`INSERT INTO model_usage(request_id,account_id,model_id,upstream_model,status)
      VALUES($1,$2,$3,$4,'running')`, [requestId, accountId, model.id, model.providerModel])
  }

  /**
   * 记录用量并结算。
   *
   * `status` 默认 `succeeded`；流式中途断开时传 `interrupted`，
   * 表示这次调用确实消耗了 token，应照常计费。
   */
  async completeUsage(
    requestId: string,
    accountId: string,
    model: ModelDefinition,
    usage: Usage,
    reservedMicros = 0,
    status: 'succeeded' | 'interrupted' = 'succeeded',
  ): Promise<void> {
    const total = usage.totalTokens || usage.promptTokens + usage.completionTokens
    const quotaDate = this.quotaDate()
    const cost = this.estimateCostMicros(model, usage.promptTokens, usage.completionTokens)
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(`UPDATE model_usage SET status=$6,prompt_tokens=$2,completion_tokens=$3,
        cached_tokens=$4,total_tokens=$5,completed_at=now() WHERE request_id=$1`, [
        requestId, usage.promptTokens, usage.completionTokens, usage.cachedTokens, total, status,
      ])
      if (model.free) {
        await client.query(`INSERT INTO model_quota_daily(account_id,quota_date,requests_used,tokens_used)
          SELECT account_id,$3::date,1,$2::bigint FROM model_usage WHERE request_id=$1
          ON CONFLICT(account_id,quota_date) DO UPDATE SET requests_used=model_quota_daily.requests_used+1,
          tokens_used=model_quota_daily.tokens_used+EXCLUDED.tokens_used,updated_at=now()`, [requestId, total, quotaDate])
      } else if (this.wallet) {
        // 结算放进同一事务：否则进程在"usage 已提交、钱还没扣"之间崩溃，
        // 会出现免费调用。对账任务只能兜住 frozen 泄漏，兜不住漏扣。
        await this.wallet.settleInTransaction(client, accountId, requestId, reservedMicros, cost, model.id)
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async failUsage(requestId: string, code: string, usage?: Usage): Promise<void> {
    await this.pool.query(`UPDATE model_usage SET status='failed',error_code=$2,prompt_tokens=$3,
      completion_tokens=$4,cached_tokens=$5,total_tokens=$6,completed_at=now() WHERE request_id=$1`, [
      requestId, code, usage?.promptTokens ?? 0, usage?.completionTokens ?? 0,
      usage?.cachedTokens ?? 0, usage?.totalTokens ?? 0,
    ])
  }

  /** 失败时释放预扣，保证不扣费。 */
  async releaseReservation(requestId: string, accountId: string, reservedMicros: number): Promise<void> {
    if (reservedMicros <= 0 || !this.wallet) return
    await this.wallet.release(accountId, requestId, reservedMicros)
  }

  async tokensUsedToday(accountId: string): Promise<number> {
    const quotaDate = this.quotaDate()
    const result = await this.pool.query('SELECT tokens_used FROM model_quota_daily WHERE account_id=$1 AND quota_date=$2::date', [accountId, quotaDate])
    return Number(result.rows[0]?.tokens_used ?? 0)
  }

  async history(accountId: string, limit = 50) {
    const result = await this.pool.query(`SELECT request_id,model_id,status,prompt_tokens,completion_tokens,
      cached_tokens,total_tokens,cost_micros,error_code,created_at,completed_at FROM model_usage
      WHERE account_id=$1 ORDER BY created_at DESC LIMIT $2`, [accountId, Math.min(100, Math.max(1, limit))])
    return result.rows
  }

  private saveCatalog(): void {
    if (!this.config.modelCatalogFile) return
    const temporary = `${this.config.modelCatalogFile}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(this.catalog, null, 2) + '\n', { mode: 0o640 })
    renameSync(temporary, this.config.modelCatalogFile)
  }

  async setEnabled(modelId: string, enabled: boolean) {
    const model = this.catalog.find(item => item.id === modelId)
    if (!model) throw new ApiError('MODEL_NOT_FOUND', 404)
    model.enabled = enabled
    this.saveCatalog()
  }

  async upsert(input: unknown): Promise<void> {
    const model = modelDefinitionSchema.parse(input)
    const index = this.catalog.findIndex(item => item.id === model.id)
    if (index >= 0) this.catalog[index] = model
    else this.catalog.push(model)
    this.catalog.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
    this.saveCatalog()
  }

  async remove(modelId: string): Promise<void> {
    const index = this.catalog.findIndex(item => item.id === modelId)
    if (index < 0) throw new ApiError('MODEL_NOT_FOUND', 404)
    this.catalog.splice(index, 1)
    this.saveCatalog()
  }
}
