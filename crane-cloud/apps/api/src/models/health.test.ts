import { readFile } from 'node:fs/promises'
import { newDb } from 'pg-mem'
import { describe, expect, it, vi } from 'vitest'
import { ModelHealthProbe, MODEL_HEALTH_FAILURE_THRESHOLD } from './health.js'
import { ModelService } from './service.js'
import type { ModelDefinition } from './catalog.js'
import { testConfig } from '../test/helpers.js'

const catalog: ModelDefinition[] = [
  { id: 'good', name: 'Good', providerModel: 'up/good', enabled: true, free: true, capabilities: ['text'], inputPriceMicrosPerMillion: 0, outputPriceMicrosPerMillion: 0, sortOrder: 0 },
  { id: 'bad', name: 'Bad', providerModel: 'up/bad', enabled: true, free: true, capabilities: ['text'], inputPriceMicrosPerMillion: 0, outputPriceMicrosPerMillion: 0, sortOrder: 1 },
]

async function setup() {
  const db = newDb()
  db.public.none(`CREATE TABLE "user" (id TEXT PRIMARY KEY,email TEXT,name TEXT,"createdAt" TEXT)`)
  for (const file of ['001_remote.sql', '002_models.sql', '004_wallet.sql', '005_admin_audit.sql', '009_model_health.sql']) {
    db.public.none(await readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'))
  }
  const pool = new (db.adapters.createPg().Pool)()
  const config = { ...testConfig, magpieBaseUrl: 'http://magpie.test/v1' }
  const service = new ModelService(pool, config, catalog.map(model => ({ ...model })))
  const fetchImpl = vi.fn()
  const probe = new ModelHealthProbe(pool, service, config, fetchImpl as unknown as typeof fetch)
  return { pool, service, probe, fetchImpl }
}

/** Answer 200 for `up/good` and `failStatus` for `up/bad` (undefined → 200 for both). */
function route(fetchImpl: ReturnType<typeof vi.fn>, failStatus = 500) {
  fetchImpl.mockImplementation(async (_url: string, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body ?? '{}')) as { model?: string }
    if (request.model === 'up/bad' && failStatus) {
      return new Response('nope', { status: failStatus })
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
}

describe('ModelHealthProbe', () => {
  it('records every enabled model and hides a model after consecutive failures', async () => {
    const { pool, service, probe, fetchImpl } = await setup()
    route(fetchImpl)

    for (let round = 1; round < MODEL_HEALTH_FAILURE_THRESHOLD; round++) {
      const result = await probe.run()
      expect(result.checked).toBe(2)
      expect(result.failed).toBe(1)
      expect(result.autoDisabled).toEqual([])
      expect(service.catalog.find(model => model.id === 'bad')?.enabled).toBe(true)
    }

    const result = await probe.run()
    expect(result.autoDisabled).toEqual(['bad'])
    expect(service.catalog.find(model => model.id === 'bad')?.enabled).toBe(false)
    expect(service.catalog.find(model => model.id === 'good')?.enabled).toBe(true)

    // The disabled model is no longer handed to accounts.
    const state = await service.state('account-a')
    expect(state.items.map(item => item.id)).toEqual(['good'])

    const snapshot = await probe.snapshot()
    expect(snapshot.find(row => row.modelId === 'bad')).toMatchObject({
      ok: false,
      consecutiveFailures: MODEL_HEALTH_FAILURE_THRESHOLD,
      error: 'HTTP 500',
    })
    expect(snapshot.find(row => row.modelId === 'good')).toMatchObject({ ok: true, consecutiveFailures: 0 })
    await pool.end()
  })

  it('resets the streak when a model starts answering again', async () => {
    const { pool, service, probe, fetchImpl } = await setup()
    route(fetchImpl)

    await probe.run()
    await probe.run()
    expect((await probe.snapshot()).find(row => row.modelId === 'bad')?.consecutiveFailures).toBe(2)

    route(fetchImpl, 0)
    await probe.run()
    expect((await probe.snapshot()).find(row => row.modelId === 'bad')?.consecutiveFailures).toBe(0)
    expect(service.catalog.find(model => model.id === 'bad')?.enabled).toBe(true)
    await pool.end()
  })

  it('does not auto-disable anything when every model fails (gateway down)', async () => {
    const { pool, service, probe, fetchImpl } = await setup()
    fetchImpl.mockResolvedValue(new Response('down', { status: 503 }))

    for (let round = 0; round < MODEL_HEALTH_FAILURE_THRESHOLD + 1; round++) {
      const result = await probe.run()
      expect(result.autoDisabled).toEqual([])
    }
    expect(service.catalog.every(model => model.enabled)).toBe(true)
    await pool.end()
  })

  it('gives a hand-re-enabled model a fresh failure count', async () => {
    const { pool, service, probe, fetchImpl } = await setup()
    route(fetchImpl)
    for (let round = 0; round <= MODEL_HEALTH_FAILURE_THRESHOLD; round++) await probe.run()
    expect(service.catalog.find(model => model.id === 'bad')?.enabled).toBe(false)

    await service.setEnabled('bad', true)
    await probe.resetFailures('bad')
    expect((await probe.snapshot()).find(row => row.modelId === 'bad')?.consecutiveFailures).toBe(0)
    const result = await probe.run()
    expect(result.autoDisabled).toEqual([])
    await pool.end()
  })
})
