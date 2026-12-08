import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import { AccountGatewayKeyService, gatewayKeyName } from './accountKeys.js'
import { testConfig } from '../test/helpers.js'

type FakeKey = { id: string; name: string; off?: boolean; expires?: string; limit?: unknown }

async function setup() {
  const keys: FakeKey[] = []
  const calls: { path: string; body: unknown }[] = []
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (request.method === 'GET' && url.pathname === '/') {
      if (url.searchParams.get('k') !== 'web-key') {
        response.writeHead(401).end()
        return
      }
      response.writeHead(303, { 'set-cookie': 'magpie_web_0=session; Path=/', location: '/' })
      response.end()
      return
    }
    if (!(request.headers.cookie ?? '').includes('magpie_web_0=session')) {
      response.writeHead(401).end()
      return
    }
    let raw = ''
    request.on('data', chunk => { raw += chunk })
    request.on('end', () => {
      const body = raw ? JSON.parse(raw) as Record<string, any> : undefined
      calls.push({ path: url.pathname, body })
      const send = (payload: unknown) => {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload))
      }
      if (url.pathname === '/api/caller-keys' && request.method === 'GET') return send({ keys })
      if (url.pathname === '/api/caller-keys/add-key') {
        const key: FakeKey = { id: `key-${keys.length + 1}`, name: String(body?.name), off: false }
        keys.push(key)
        return send({ keys })
      }
      if (url.pathname === '/api/caller-keys/limit-key') {
        const key = keys.find(item => item.id === body?.key)
        if (key) key.limit = body?.limit
        return send({ keys })
      }
      if (url.pathname === '/api/caller-keys/copy-key') {
        const key = keys.find(item => item.id === body?.key)
        return key ? send({ secret: `secret-${key.id}` }) : response.writeHead(404).end()
      }
      response.writeHead(404).end()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing magpie port')

  const db = newDb()
  db.public.none('CREATE TABLE IF NOT EXISTS schema_migrations(version TEXT PRIMARY KEY)')
  db.public.none('CREATE TABLE IF NOT EXISTS "user" (id TEXT PRIMARY KEY, email TEXT, name TEXT)')
  for (const file of ['002_models.sql', '004_wallet.sql', '007_account_gateway_keys.sql']) {
    db.public.none(await readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'))
  }
  const pool = new (db.adapters.createPg().Pool)()
  const service = new AccountGatewayKeyService(pool, {
    ...testConfig,
    magpieWebUrl: `http://127.0.0.1:${address.port}`,
    magpieWebKey: 'web-key',
    freeDailyTokenQuota: 10_000_000,
  })

  return {
    keys,
    calls,
    pool,
    service,
    async close() {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await pool.end()
    },
  }
}

describe('per-account Magpie gateway keys', () => {
  it('provisions one key per account and stores its secret encrypted', async () => {
    const harness = await setup()
    const secret = await harness.service.secretFor('account-a')

    expect(secret).toBe('secret-key-1')
    expect(harness.keys).toHaveLength(1)
    expect(harness.keys[0]).toMatchObject({
      name: gatewayKeyName('account-a'),
      limit: { period: 'day', tokens: 10_000_000 },
    })

    const row = await harness.pool.query<{ magpie_key_id: string; magpie_key_secret: string }>(
      'SELECT magpie_key_id,magpie_key_secret FROM account_gateway_keys WHERE account_id=$1',
      ['account-a'],
    )
    expect(row.rows[0]?.magpie_key_id).toBe('key-1')
    expect(row.rows[0]?.magpie_key_secret).not.toContain('secret-key-1')
    expect(row.rows[0]?.magpie_key_secret.startsWith('v1.')).toBe(true)

    await harness.close()
  })

  it('reuses the stored key and gives each account a separate one', async () => {
    const harness = await setup()
    expect(await harness.service.secretFor('account-a')).toBe('secret-key-1')
    expect(await harness.service.secretFor('account-a')).toBe('secret-key-1')
    expect(await harness.service.secretFor('account-b')).toBe('secret-key-2')

    expect(harness.keys).toHaveLength(2)
    expect(harness.keys.map(key => key.name).sort()).toEqual([
      gatewayKeyName('account-a'),
      gatewayKeyName('account-b'),
    ])
    expect(harness.calls.filter(call => call.path === '/api/caller-keys/add-key')).toHaveLength(2)

    await harness.close()
  })

  it('honours the account daily quota override and reprovisions a broken row', async () => {
    const harness = await setup()
    await harness.pool.query(
      "INSERT INTO account_model_settings(account_id,daily_free_tokens,allow_paid) VALUES('account-c',12345,TRUE)",
    )
    expect(await harness.service.secretFor('account-c')).toBe('secret-key-1')
    const created = harness.keys.find(key => key.name === gatewayKeyName('account-c'))
    expect(created?.limit).toEqual({ period: 'day', tokens: 12345 })

    await harness.pool.query(
      "UPDATE account_gateway_keys SET magpie_key_secret='garbage' WHERE account_id='account-c'",
    )
    harness.service.invalidate('account-c')
    // 同一账号仍然复用 Magpie 上已有的同名 key，只是把本地坏掉的密文重写。
    expect(await harness.service.secretFor('account-c')).toBe('secret-key-1')
    expect(harness.keys).toHaveLength(1)
    const repaired = await harness.pool.query<{ magpie_key_secret: string }>(
      'SELECT magpie_key_secret FROM account_gateway_keys WHERE account_id=$1',
      ['account-c'],
    )
    expect(repaired.rows[0]?.magpie_key_secret.startsWith('v1.')).toBe(true)

    await harness.close()
  })
})
