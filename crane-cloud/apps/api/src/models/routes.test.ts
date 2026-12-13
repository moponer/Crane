import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import Fastify from 'fastify'
import { newDb } from 'pg-mem'
import { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { registerModelRoutes } from './routes.js'
import { ModelService } from './service.js'
import { WalletService } from '../wallet/service.js'
import { ApiError, errorBody } from '../errors.js'
import type { ModelDefinition } from './catalog.js'
import { testConfig } from '../test/helpers.js'

const catalog: ModelDefinition[] = [
  { id: 'free-test', name: 'Free Test', providerModel: 'upstream-free', vendor: 'DeepSeek', enabled: true, free: true, capabilities: ['text'], inputPriceMicrosPerMillion: 0, outputPriceMicrosPerMillion: 0, sortOrder: 0 },
  { id: 'paid-test', name: 'Paid Test', providerModel: 'upstream-paid', enabled: true, free: false, capabilities: ['text'], inputPriceMicrosPerMillion: 1000, outputPriceMicrosPerMillion: 2000, sortOrder: 1 },
]
const fakeAuth = { api: { getSession: async () => ({ user: { id: 'account-a' } }) } } as any

async function setup(handler: Parameters<typeof createServer>[1]) {
  const upstream = createServer(handler)
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const address = upstream.address()
  if (!address || typeof address === 'string') throw new Error('missing upstream port')

  const db = newDb()
  db.public.none(`CREATE TABLE "user" (id TEXT PRIMARY KEY,email TEXT,name TEXT,"createdAt" TEXT)`)
  for (const file of ['001_remote.sql', '002_models.sql', '004_wallet.sql']) {
    db.public.none(await readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'))
  }
  const pool = new (db.adapters.createPg().Pool)()
  // 停用校验会查 user.status，测试账号必须先存在。
  await pool.query(`INSERT INTO "user"(id,email,name) VALUES('account-a','a@test','A')`)

  const modelConfig = { ...testConfig, magpieBaseUrl: `http://127.0.0.1:${address.port}/v1`, magpieWebKey: 'test-web' }
  const gatewayKeys = { secretFor: async () => 'test-key', invalidate: () => undefined }
  const wallet = new WalletService(pool)
  const models = new ModelService(pool, modelConfig, catalog, wallet)
  const app = Fastify()
  // 与 app.ts 保持一致，否则测试拿不到真实的错误响应体。
  app.setErrorHandler((error, request, reply) => {
    const result = error instanceof z.ZodError
      ? { status: 400, body: { error: { code: 'INVALID_MESSAGE', message: 'INVALID_MESSAGE', requestId: request.id, retryable: false } } }
      : errorBody(error instanceof ApiError ? error : error)
    return reply.code(result.status).send(result.body)
  })
  registerModelRoutes(app, fakeAuth, models, modelConfig, pool, gatewayKeys)
  await app.listen({ host: '127.0.0.1', port: 0 })
  const appAddress = app.server.address()
  if (!appAddress || typeof appAddress === 'string') throw new Error('missing app port')
  return {
    base: `http://127.0.0.1:${appAddress.port}`,
    models,
    wallet,
    pool,
    async close() {
      await app.close()
      upstream.closeAllConnections()
      await new Promise<void>(resolve => upstream.close(() => resolve()))
      await pool.end()
    },
  }
}

/** 轮询等待异步副作用落库，避免用固定 sleep 造成偶发失败。 */
async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('condition not met in time')
}

describe('model OpenAI-compatible proxy', () => {
  it('returns each model vendor in the config catalog', async () => {
    const harness = await setup((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{}')
    })
    const response = await fetch(`${harness.base}/v1/config/models`, { headers: { authorization: 'Bearer test' } })
    expect(response.status).toBe(200)
    const body = await response.json() as { items: { id: string; vendor?: string }[] }
    expect(body.items.find(item => item.id === 'free-test')?.vendor).toBe('DeepSeek')
    await harness.close()
  })

  it('maps the public model id, streams SSE and persists usage', async () => {
    let upstreamModel = ''
    const harness = await setup(async (request, response) => {
      let body = ''
      for await (const chunk of request) body += chunk
      upstreamModel = JSON.parse(body).model
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n')
      response.end('data: {"usage":{"prompt_tokens":12,"completion_tokens":4,"total_tokens":16}}\n\ndata: [DONE]\n\n')
    })

    const response = await fetch(`${harness.base}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'free-test', messages: [{ role: 'user', content: 'hello' }], stream: true }),
    })
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('"content":"ok"')
    expect(upstreamModel).toBe('upstream-free')
    expect((await harness.models.history('account-a'))[0]).toMatchObject({ status: 'succeeded', total_tokens: 16 })
    expect((await harness.models.state('account-a')).freeQuota.usedTokens).toBe(16)
    await harness.close()
  })

  it('rejects a paid model with 402 when the balance is empty', async () => {
    const harness = await setup((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{}')
    })
    await harness.models.updateSettings('account-a', 'paid-test', true)
    const response = await fetch(`${harness.base}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'paid-test', messages: [{ role: 'user', content: 'hi' }], max_tokens: 100 }),
    })
    expect(response.status).toBe(402)
    const body = await response.json() as { error: { code: string; details?: { requiredMicros: number; balanceMicros: number } } }
    expect(body.error.code).toBe('INSUFFICIENT_BALANCE')
    expect(body.error.details?.balanceMicros).toBe(0)
    expect(body.error.details?.requiredMicros).toBeGreaterThan(0)
    await harness.close()
  })

  it('charges a paid call and leaves no frozen balance', async () => {
    const harness = await setup((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"usage":{"prompt_tokens":1000,"completion_tokens":500,"total_tokens":1500}}')
    })
    await harness.models.updateSettings('account-a', 'paid-test', true)
    await harness.wallet.topUp('account-a', 100_000, 'admin')
    const response = await fetch(`${harness.base}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'paid-test', messages: [{ role: 'user', content: 'hi' }], max_tokens: 1000 }),
    })
    expect(response.status).toBe(200)
    const snapshot = await harness.wallet.snapshot('account-a')
    expect(snapshot.frozenMicros).toBe(0)
    expect(snapshot.balanceMicros).toBeLessThan(100_000)
    const ledger = await harness.wallet.ledger('account-a')
    expect(ledger.map(entry => entry.kind)).toEqual(['charge', 'topup'])
    await harness.close()
  })

  it('still charges tokens already consumed when the client aborts mid-stream', async () => {
    // 上游先发一段内容与 usage，然后故意挂住不结束，让客户端能主动断开。
    const harness = await setup((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')
      response.write('data: {"usage":{"prompt_tokens":500,"completion_tokens":500,"total_tokens":1000}}\n\n')
      // 不调用 end()：保持连接，模拟"生成到一半"。
    })

    const controller = new AbortController()
    const request = fetch(`${harness.base}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'free-test', messages: [{ role: 'user', content: 'hi' }], stream: true }),
      signal: controller.signal,
    }).catch(() => undefined)

    // 读到第一段后立刻中断，模拟用户划走/断网。
    await waitFor(async () => (await harness.models.history('account-a')).length > 0)
    controller.abort()
    await request

    // 关键断言：已经消耗的 token 必须记账，不能因为断开就白送。
    await waitFor(async () => {
      const rows = await harness.models.history('account-a')
      return rows[0]?.status !== 'running'
    })
    const rows = await harness.models.history('account-a')
    expect(rows[0].status).not.toBe('running')
    expect(Number(rows[0].total_tokens)).toBeGreaterThan(0)
    await harness.close()
  })

  it('refunds the reservation when the upstream fails', async () => {
    const harness = await setup((_request, response) => {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end('{"error":"boom"}')
    })
    await harness.models.updateSettings('account-a', 'paid-test', true)
    await harness.wallet.topUp('account-a', 100_000, 'admin')
    const response = await fetch(`${harness.base}/v1/chat/completions`, {
      method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'paid-test', messages: [{ role: 'user', content: 'hi' }], max_tokens: 1000 }),
    })
    expect(response.status).toBe(500)
    const snapshot = await harness.wallet.snapshot('account-a')
    expect(snapshot.balanceMicros).toBe(100_000)
    expect(snapshot.frozenMicros).toBe(0)
    expect((await harness.wallet.ledger('account-a')).map(entry => entry.kind)).toEqual(['topup'])
    await harness.close()
  })

  it('blocks a suspended account with 403', async () => {
    const harness = await setup((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{}')
    })
    await harness.pool.query(`UPDATE "user" SET status='suspended' WHERE id='account-a'`)
    const response = await fetch(`${harness.base}/v1/config/models`, { headers: { authorization: 'Bearer test' } })
    expect(response.status).toBe(403)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('ACCOUNT_SUSPENDED')
    await harness.close()
  })
})
