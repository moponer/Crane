import { createServer } from 'node:http'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { registerRoutes } from './routes.js'
import { RemoteGateway } from './gateway.js'
import { MemoryRemoteStore } from './store/memory.js'
import { testConfig, testDevice } from './test/helpers.js'

const hostId = '40000000-0000-4000-8000-000000000001'
const clientId = '40000000-0000-4000-8000-000000000002'

function fakeAuth() {
  return {
    api: {
      getSession: async ({ headers }: { headers: Headers }) => {
        const token = headers.get('authorization')?.replace('Bearer ', '')
        return token ? { user: { id: token } } : null
      },
    },
  } as any
}

describe('Remote HTTP API', () => {
  let gateway: RemoteGateway | undefined
  afterEach(() => gateway?.close())

  it('registers same-account devices and filters Host discovery', async () => {
    const store = new MemoryRemoteStore(testConfig)
    gateway = new RemoteGateway(createServer(), store, testConfig.publicUrl)
    const app = Fastify()
    registerRoutes(app, { auth: fakeAuth(), store, gateway, config: testConfig })
    const host = await app.inject({ method: 'POST', url: '/api/v1/devices/register', headers: { authorization: 'Bearer account-a' }, payload: { v: 1, device: testDevice('host', hostId, 1) } })
    const client = await app.inject({ method: 'POST', url: '/api/v1/devices/register', headers: { authorization: 'Bearer account-a' }, payload: { v: 1, device: testDevice('client', clientId, 2) } })
    expect(host.statusCode).toBe(200)
    expect(client.statusCode).toBe(200)
    const pair = client.json()
    const hosts = await app.inject({ method: 'GET', url: '/api/v1/devices', headers: { authorization: `Bearer ${pair.accessToken}` } })
    expect(hosts.statusCode).toBe(200)
    expect(hosts.json().items).toHaveLength(1)
    expect(hosts.json().items[0].deviceId).toBe(hostId)
    expect(hosts.json().items[0].identityKey).toBeUndefined()
    expect(typeof hosts.json().items[0].membershipId).toBe('string')
    const peer = await app.inject({ method: 'GET', url: `/api/v1/devices/${hostId}`, headers: { authorization: `Bearer ${pair.accessToken}` } })
    expect(peer.statusCode).toBe(200)
    expect(peer.json().identityKey).toBe(testDevice('host', hostId, 1).identityKey)
    expect(peer.json().membershipId).toBe(hosts.json().items[0].membershipId)
    const accountHosts = await app.inject({ method: 'GET', url: '/api/v1/account/devices', headers: { authorization: 'Bearer account-a' } })
    expect(accountHosts.statusCode).toBe(200)
    expect(accountHosts.json().items).toHaveLength(1)
    expect(accountHosts.json().items[0].identityKey).toBeUndefined()
    const membership = await app.inject({ method: 'GET', url: '/api/v1/devices/self/membership', headers: { authorization: `Bearer ${pair.accessToken}` } })
    expect(membership.json()).toEqual({ status: 'none', expiresAt: null })
    await app.close()
  })
})
