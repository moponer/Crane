import { readFile } from 'node:fs/promises'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import { ModelService } from './service.js'
import type { ModelDefinition } from './catalog.js'
import { WalletService } from '../wallet/service.js'
import { testConfig } from '../test/helpers.js'

const catalog: ModelDefinition[] = [
  { id: 'free-test', name: 'Free Test', providerModel: 'upstream-free', vendor: 'DeepSeek', enabled: true, free: true, capabilities: ['text', 'tools'], inputPriceMicrosPerMillion: 0, outputPriceMicrosPerMillion: 0, sortOrder: 0 },
  { id: 'paid-test', name: 'Paid Test', providerModel: 'upstream-paid', enabled: true, free: false, capabilities: ['text'], inputPriceMicrosPerMillion: 1000, outputPriceMicrosPerMillion: 2000, sortOrder: 1 },
]

async function setup() {
  const db = newDb()
  // Better Auth 的表在生产由 auth migrate 创建；测试里先建最小 user 表，
  // 否则 004_wallet.sql 的 ALTER TABLE "user" 会失败。
  db.public.none(`CREATE TABLE "user" (id TEXT PRIMARY KEY,email TEXT,name TEXT,"createdAt" TEXT)`)
  for (const file of ['001_remote.sql', '002_models.sql', '004_wallet.sql']) {
    db.public.none(await readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'))
  }
  const pool = new (db.adapters.createPg().Pool)()
  const wallet = new WalletService(pool)
  const service = new ModelService(pool, { ...testConfig, magpieBaseUrl: 'http://magpie.test/v1', magpieWebKey: 'test-web' }, catalog, wallet)
  return { pool, wallet, service }
}

describe('ModelService', () => {
  it('exposes the upstream vendor in the public model list', async () => {
    const { pool, service } = await setup()
    const state = await service.state('account-a')
    const free = state.items.find(item => item.id === 'free-test')
    // 有 vendor 就透出，方便客户端区分同名模型的上游来源。
    expect(free?.vendor).toBe('DeepSeek')
    // 未配置 vendor 的模型不应显示 undefined 字符串，而是留空。
    const paid = state.items.find(item => item.id === 'paid-test')
    expect(paid?.vendor).toBeUndefined()
    await pool.end()
  })

  it('stores account defaults and accumulates free usage', async () => {
    const { pool, service } = await setup()
    expect((await service.state('account-a')).defaultModelId).toBe('free-test')
    await service.updateSettings('account-a', 'free-test', false)
    const model = await service.resolve('account-a', 'free-test')
    await service.startUsage('request-1', 'account-a', model)
    await service.completeUsage('request-1', 'account-a', model, { promptTokens: 80, completionTokens: 40, cachedTokens: 10, totalTokens: 120 })
    expect((await pool.query('SELECT account_id,quota_date,tokens_used FROM model_quota_daily')).rows).toMatchObject([{ account_id: 'account-a', tokens_used: 120 }])
    expect((await service.state('account-a')).freeQuota.usedTokens).toBe(120)
    expect((await service.history('account-a'))[0]).toMatchObject({ request_id: 'request-1', status: 'succeeded', total_tokens: 120 })
    await pool.end()
  })

  it('rejects a paid model when the account has no balance', async () => {
    const { pool, service } = await setup()
    await service.updateSettings('account-a', 'paid-test', true)
    await expect(service.resolve('account-a', 'paid-test', 1000)).rejects.toMatchObject({ code: 'INSUFFICIENT_BALANCE' })
    await pool.end()
  })

  it('reserves, charges the real cost, and keeps the ledger consistent', async () => {
    const { pool, wallet, service } = await setup()
    await service.updateSettings('account-a', 'paid-test', true)
    await wallet.topUp('account-a', 10_000, 'admin', 'test topup')
    const model = await service.resolve('account-a', 'paid-test', 1000)
    await service.startUsage('request-2', 'account-a', model)
    const reserved = await service.reserveFor('request-2', 'account-a', model, 100, 1000)
    expect(reserved).toBe(service.estimateCostMicros(model, 100, 1000))
    expect((await wallet.snapshot('account-a')).frozenMicros).toBe(reserved)
    // 1000 输入 + 500 输出 → 1000*1000/1e6 + 500*2000/1e6 = 1 + 1 = 2 微元
    await service.completeUsage('request-2', 'account-a', model, { promptTokens: 1000, completionTokens: 500, cachedTokens: 0, totalTokens: 1500 }, reserved)
    const snapshot = await wallet.snapshot('account-a')
    expect(snapshot.frozenMicros).toBe(0)
    expect(snapshot.balanceMicros).toBe(10_000 - 2)
    const ledger = await wallet.ledger('account-a')
    expect(ledger.map(entry => entry.kind)).toEqual(['charge', 'topup'])
    expect(ledger[0]?.amountMicros).toBe(-2)
    await pool.end()
  })

  it('releases the reservation on failure without charging', async () => {
    const { pool, wallet, service } = await setup()
    await service.updateSettings('account-a', 'paid-test', true)
    await wallet.topUp('account-a', 10_000, 'admin')
    const model = await service.resolve('account-a', 'paid-test', 1000)
    await service.startUsage('request-3', 'account-a', model)
    const reserved = await service.reserveFor('request-3', 'account-a', model, 100, 1000)
    await service.failUsage('request-3', 'UPSTREAM_UNAVAILABLE')
    await service.releaseReservation('request-3', 'account-a', reserved)
    const snapshot = await wallet.snapshot('account-a')
    expect(snapshot.balanceMicros).toBe(10_000)
    expect(snapshot.frozenMicros).toBe(0)
    expect((await wallet.ledger('account-a')).map(entry => entry.kind)).toEqual(['topup'])
    await pool.end()
  })

  it('treats an account quota override as the daily free allowance', async () => {
    const { pool, service } = await setup()
    expect((await service.dailyFreeTokens('account-a'))).toBe(testConfig.freeDailyTokenQuota)
    await pool.query(`INSERT INTO account_model_settings(account_id,daily_free_tokens) VALUES('account-a',5)`)
    expect((await service.dailyFreeTokens('account-a'))).toBe(5)
    await pool.end()
  })
})
