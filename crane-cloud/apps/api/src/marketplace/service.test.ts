import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import Fastify from 'fastify'
import { newDb } from 'pg-mem'
import { z } from 'zod'
import { describe, expect, it } from 'vitest'
import { ApiError, errorBody } from '../errors.js'
import { registerMarketplaceRoutes } from './routes.js'
import { MarketplaceService } from './service.js'

async function setup() {
  const db = newDb()
  for (const file of ['001_remote.sql', '008_marketplace.sql']) {
    db.public.none(await readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'))
  }
  const pool = new (db.adapters.createPg().Pool)()
  const market = new MarketplaceService(pool, 'https://cloud.example.com')
  return { pool, market }
}

function file(path: string, content: string) {
  const buffer = Buffer.from(content, 'utf8')
  return {
    path,
    content_base64: buffer.toString('base64'),
    sha256: createHash('sha256').update(buffer).digest('hex'),
  }
}

function submission(overrides: Record<string, unknown> = {}) {
  return {
    id: 'demo-ext',
    name: 'demo-ext',
    version: '1.0.0',
    title: 'Demo Extension',
    description: 'A test extension',
    type: 'stdio',
    install: { type: 'stdio', cmd: 'node', args_template: ['${EXTENSION_DIR}/index.js'] },
    files: [file('index.js', 'console.log(1)\n')],
    ...overrides,
  }
}

const fakeAuth = { api: { getSession: async () => ({ user: { id: 'account-a' } }) } } as any

describe('MarketplaceService', () => {
  it('keeps pending submissions invisible until review publishes them', async () => {
    const { pool, market } = await setup()
    expect(await market.submit('account-a', submission())).toMatchObject({ status: 'pending' })
    expect((await market.publicIndex()).extensions).toHaveLength(0)
    expect((await market.submissionsBy('account-a'))[0]).toMatchObject({ status: 'pending' })
    await expect(market.asset('demo-ext', '1.0.0', 'index.js')).rejects.toMatchObject({
      code: 'MARKETPLACE_ASSET_NOT_FOUND',
    })

    await market.review('demo-ext', '1.0.0', 'publish', undefined, 'admin')
    const index = await market.publicIndex()
    expect(index.extensions).toHaveLength(1)
    expect(index.extensions[0]).toMatchObject({
      id: 'demo-ext',
      version: '1.0.0',
      entry: 'extensions/demo-ext/1.0.0',
    })
    expect(index.version).toBeGreaterThan(0)

    const detail = await market.detail('demo-ext', '1.0.0') as any
    expect(detail.install.files[0]).toMatchObject({
      path: 'index.js',
      sha256: file('index.js', 'console.log(1)\n').sha256,
      url: 'https://cloud.example.com/api/v1/marketplace/assets/demo-ext/1.0.0/index.js',
    })
    expect((await market.asset('demo-ext', '1.0.0', 'index.js')).content).toContain('console.log')
    expect((await market.submissionsBy('account-a'))[0].status).toBe('published')
    await pool.end()
  })

  it('hides taken-down versions, pushes revocations and restores them', async () => {
    const { pool, market } = await setup()
    await market.submit('account-a', submission())
    await market.review('demo-ext', '1.0.0', 'publish', undefined, 'admin')
    const before = (await market.publicIndex()).version

    await market.takedown('demo-ext', undefined, true, 'malware', 'admin')
    expect((await market.publicIndex()).extensions).toHaveLength(0)
    expect(await market.revoked()).toEqual([{ id: 'demo-ext', version: '1.0.0' }])
    expect((await market.state(before)).revoked).toHaveLength(1)
    const after = (await market.publicIndex()).version
    expect((await market.state(after)).revoked).toHaveLength(0)
    await expect(market.asset('demo-ext', '1.0.0', 'index.js')).rejects.toMatchObject({
      code: 'MARKETPLACE_ASSET_NOT_FOUND',
    })

    await market.restore('demo-ext', 'admin')
    expect((await market.publicIndex()).extensions).toHaveLength(1)
    expect(await market.revoked()).toHaveLength(0)
    await pool.end()
  })

  it('rejects mismatched sha256 and ui resources that are not in files', async () => {
    const { pool, market } = await setup()
    const bad = file('index.js', 'console.log(1)\n')
    await expect(market.submit('account-a', submission({
      files: [{ ...bad, sha256: '0'.repeat(64) }],
    }))).rejects.toMatchObject({ code: 'MARKETPLACE_SHA256_MISMATCH' })
    expect((await market.submissionsBy('account-a')).length).toBe(0)

    await expect(market.submit('account-a', submission({
      has_ui: true,
      ui: { resources: [{ uri: 'ui://demo/settings', title: 'Settings', path: 'missing.html', width: 800, height: 600 }] },
    }))).rejects.toBeInstanceOf(z.ZodError)
    await pool.end()
  })

  it('serves ETag-tagged index and hides assets of unpublished versions', async () => {
    const { pool, market } = await setup()
    const app = Fastify()
    app.setErrorHandler((error, request, reply) => {
      const result = error instanceof z.ZodError
        ? { status: 400, body: { error: { code: 'INVALID_MESSAGE', message: 'INVALID_MESSAGE', requestId: request.id, retryable: false } } }
        : errorBody(error)
      return reply.code(result.status).send(result.body)
    })
    registerMarketplaceRoutes(app, fakeAuth, market, pool)
    await app.listen({ host: '127.0.0.1', port: 0 })
    const address = app.server.address()
    if (!address || typeof address === 'string') throw new Error('missing port')
    const base = `http://127.0.0.1:${address.port}`

    const first = await fetch(`${base}/api/v1/marketplace/index`)
    expect(first.status).toBe(200)
    const etag = first.headers.get('etag')
    expect(etag).toMatch(/^"\d+"$/)
    const second = await fetch(`${base}/api/v1/marketplace/index`, { headers: { 'if-none-match': etag ?? '' } })
    expect(second.status).toBe(304)

    await market.submit('account-a', submission())
    const missing = await fetch(`${base}/api/v1/marketplace/assets/demo-ext/1.0.0/index.js`)
    expect(missing.status).toBe(404)
    await app.close()
    await pool.end()
  })

  it('rejects a second owner taking over an existing package id', async () => {
    const { pool, market } = await setup()
    await market.submit('account-a', submission())
    await expect(market.submit('account-b', submission({ title: 'Forked' }))).rejects.toMatchObject({
      code: 'MARKETPLACE_ID_OWNED',
    })
    await pool.end()
  })
})
