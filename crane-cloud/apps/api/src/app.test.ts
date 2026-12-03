import { readFile } from 'node:fs/promises'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import { createCloudApp } from './app.js'
import { testConfig } from './test/helpers.js'

describe('createCloudApp', () => {
  it('starts the HTTP service and responds to health checks', async () => {
    const db = newDb()
    db.public.none(await readFile(new URL('./db/001_remote.sql', import.meta.url), 'utf8'))
    const pool = new (db.adapters.createPg().Pool)()
    const cloud = await createCloudApp(pool, testConfig)
    await cloud.fastify.listen({ host: '127.0.0.1', port: 0 })
    const address = cloud.fastify.server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const response = await fetch(`http://127.0.0.1:${address.port}/health`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'ok', remote: 'v1' })
    await cloud.close()
    await pool.end()
  })

  it('requires the internal admin key for management APIs', async () => {
    const db = newDb()
    // user 表由 Better Auth 创建；迁移里的 ALTER 需要它先存在。
    db.public.none('CREATE TABLE "user" (id TEXT PRIMARY KEY,email TEXT,name TEXT,"createdAt" TEXT)')
    for (const file of ['001_remote.sql', '002_models.sql', '004_wallet.sql', '005_admin_audit.sql']) db.public.none(await readFile(new URL(`./db/${file}`, import.meta.url), 'utf8'))
    const pool = new (db.adapters.createPg().Pool)()
    const cloud = await createCloudApp(pool, { ...testConfig, adminApiKey: 'test-admin-key', adminUser: 'admin', adminPassword: 'test-password' })
    await cloud.fastify.listen({ host: '127.0.0.1', port: 0 })
    const address = cloud.fastify.server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const base = `http://127.0.0.1:${address.port}`
    expect((await fetch(`${base}/v1/admin/overview`)).status).toBe(401)
    const response = await fetch(`${base}/v1/admin/overview`, { headers: { 'x-crane-admin-key': 'test-admin-key' } })
    expect(response.status).toBe(200)
    expect((await response.json()).users).toBe(0)
    expect((await fetch(`${base}/admin/`)).status).toBe(200)
    const login = await fetch(`${base}/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'test-password' }) })
    expect(login.status).toBe(200)
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]
    expect(cookie).toContain('crane_admin_session=')
    const sessionPage = await fetch(`${base}/admin/`, { headers: { cookie } })
    expect(await sessionPage.text()).toContain('id="magpie-frame"')
    expect((await fetch(`${base}/v1/admin/overview`, { headers: { cookie } })).status).toBe(200)
    expect((await fetch(`${base}/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'wrong' }) })).status).toBe(401)
    await cloud.close()
    await pool.end()
  })

  it('serves a landing page that never stores the token in localStorage', async () => {
    const db = newDb()
    db.public.none(await readFile(new URL('./db/001_remote.sql', import.meta.url), 'utf8'))
    const pool = new (db.adapters.createPg().Pool)()
    const cloud = await createCloudApp(pool, testConfig)
    await cloud.fastify.listen({ host: '127.0.0.1', port: 0 })
    const address = cloud.fastify.server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const base = `http://127.0.0.1:${address.port}`

    const response = await fetch(`${base}/`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    const html = await response.text()

    // 凭据只能走 HttpOnly Cookie：页面里不允许出现任何 localStorage 调用。
    expect(html).not.toMatch(/localStorage\.(get|set|remove)Item/)
    expect(html).not.toMatch(/localStorage\s*\[/)
    // 落地页必须覆盖四个核心区块，缺一个就说明退化。
    for (const section of ['id="devices"', 'id="wallet"', 'id="models"', 'id="usage"']) {
      expect(html).toContain(section)
    }
    // 登录即注册的兜底必须存在。
    expect(html).toContain('/api/auth/sign-up/email')

    await cloud.close()
    await pool.end()
  })

  it('sends hardened security headers on HTML responses', async () => {
    const db = newDb()
    db.public.none(await readFile(new URL('./db/001_remote.sql', import.meta.url), 'utf8'))
    const pool = new (db.adapters.createPg().Pool)()
    const cloud = await createCloudApp(pool, testConfig)
    await cloud.fastify.listen({ host: '127.0.0.1', port: 0 })
    const address = cloud.fastify.server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const base = `http://127.0.0.1:${address.port}`

    const response = await fetch(`${base}/`)
    const csp = response.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("default-src 'self'")
    // Magpie 是同源 iframe，必须允许 self，否则后台嵌入会白屏。
    expect(csp).toContain("frame-src 'self'")
    expect(csp).toContain("object-src 'none'")
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(response.headers.get('referrer-policy')).toBe('same-origin')

    // JSON 接口不该被塞 CSP，避免影响客户端缓存与调试。
    const health = await fetch(`${base}/health`)
    expect(health.headers.get('content-security-policy')).toBeNull()

    // Magpie 是代理的第三方 SPA：不能替它决定资源策略，否则上游换构建就白屏。
    const magpie = await fetch(`${base}/magpie/`)
    expect(magpie.headers.get('content-security-policy')).toBeNull()

    await cloud.close()
    await pool.end()
  })
})
