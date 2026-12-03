import { createServer } from 'node:http'
import { once } from 'node:events'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { registerMagpieAdminProxy } from './magpieProxy.js'
import { testConfig } from '../test/helpers.js'

describe('Magpie unified admin proxy', () => {
  it('exchanges the server web key once and never exposes it to the browser', async () => {
    let seenEncoding = ''
    const upstream = createServer((request, response) => {
      seenEncoding = String(request.headers['accept-encoding'] ?? '')
      if (request.url === '/?k=server-secret') {
        response.writeHead(303, { 'set-cookie': 'magpie_session=private; Path=/', location: '/' })
        response.end()
        return
      }
      if (request.headers.cookie !== 'magpie_session=private') {
        response.writeHead(401).end()
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"ok":true}')
    })
    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const address = upstream.address()
    if (!address || typeof address === 'string') throw new Error('no upstream port')

    // The production listener is loopback-only; this test uses a mock on a
    // temporary port by replacing the global fetch target in the test harness.
    const originalFetch = globalThis.fetch
    globalThis.fetch = (input: any, init?: any) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
      url.port = String(address.port)
      return originalFetch(url, init)
    }
    const app = Fastify()
    registerMagpieAdminProxy(app, { ...testConfig, adminApiKey: 'admin-test', magpieWebKey: 'server-secret' })
    const response = await app.inject({ method: 'GET', url: '/magpie/', headers: { 'x-crane-admin-key': 'admin-test' } })
    expect(response.statusCode).toBe(200)
    expect(seenEncoding).toBe('identity')
    expect(response.headers['set-cookie']).toContain('crane_magpie_session=')
    expect(response.headers['set-cookie']).not.toContain('server-secret')
    const cookie = (response.headers['set-cookie'] as string).split(';')[0]
    expect((await app.inject({ method: 'GET', url: '/magpie/api/state', headers: { 'x-crane-admin-key': 'admin-test', cookie } })).statusCode).toBe(200)
    globalThis.fetch = originalFetch
    await app.close()
    upstream.closeAllConnections()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
  })
})
