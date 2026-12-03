import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket, { type RawData } from 'ws'
import { createControlFrame, type ControlFrame } from '@dsh-remote/protocol'
import { RemoteGateway } from './gateway.js'
import { MemoryRemoteStore } from './store/memory.js'
import { testConfig, testDevice } from './test/helpers.js'

const hostId = '20000000-0000-4000-8000-000000000001'
const clientId = '20000000-0000-4000-8000-000000000002'

class FrameClient {
  private readonly frames: ControlFrame[] = []
  private waiting: (() => void) | undefined
  readonly closed: Promise<{ code: number; reason: string }>
  constructor(readonly ws: WebSocket) {
    ws.on('message', (data: RawData) => {
      this.frames.push(JSON.parse(data.toString()))
      this.waiting?.()
      this.waiting = undefined
    })
    this.closed = new Promise(resolve => ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() })))
  }
  async next(type?: string): Promise<ControlFrame> {
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      const index = this.frames.findIndex(frame => !type || frame.type === type)
      if (index >= 0) return this.frames.splice(index, 1)[0]!
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('frame timeout')), 100)
        this.waiting = () => { clearTimeout(timer); resolve() }
      })
    }
    throw new Error(`frame timeout: ${type ?? 'any'}`)
  }
  send(type: string, payload: unknown): void {
    this.ws.send(JSON.stringify(createControlFrame(type as any, payload)))
  }
}

async function setup() {
  const store = new MemoryRemoteStore(testConfig)
  const host = await store.register('account-a', testDevice('host', hostId, 1))
  const client = await store.register('account-a', testDevice('client', clientId, 2))
  const server: Server = createServer()
  const gateway = new RemoteGateway(server, store, 'http://127.0.0.1')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  const url = `ws://127.0.0.1:${address.port}/ws/v1/connect`
  const open = async (device: typeof host, role: 'host' | 'client') => {
    const socket = new WebSocket(url)
    await once(socket, 'open')
    const frameClient = new FrameClient(socket)
    frameClient.send('hello', { role, deviceId: device === host ? hostId : clientId, accessToken: device.accessToken, protocols: [1], capabilities: ['transport.relay'], clientVersion: '0.1.0' })
    await frameClient.next('hello.ack')
    return frameClient
  }
  return { store, gateway, server, open, host, client }
}

async function cleanup(server: Server, gateway: RemoteGateway) {
  gateway.close()
  server.closeAllConnections()
  await new Promise<void>(resolve => server.close(() => resolve()))
}

describe('RemoteGateway', () => {
  let active: Awaited<ReturnType<typeof setup>> | undefined
  afterEach(async () => { if (active) await cleanup(active.server, active.gateway); active = undefined })

  it('establishes a Relay link and rejects replayed counters', async () => {
    active = await setup()
    const host = await active.open(active.host, 'host')
    const client = await active.open(active.client, 'client')
    client.send('connect.request', { hostDeviceId: hostId, preferredTransports: ['relay'] })
    const incoming = await host.next('connect.incoming')
    const connectionId = (incoming.payload as any).connectionId
    host.send('connect.accepted', { connectionId })
    await client.next('connect.accepted')
    client.send('transport.selected', { connectionId, targetDeviceId: hostId, transport: 'relay' })
    await host.next('transport.selected')
    client.send('secure.handshake', { connectionId, targetDeviceId: hostId, step: 1, data: Buffer.from('one').toString('base64url') })
    await host.next('secure.handshake')
    host.send('secure.handshake', { connectionId, targetDeviceId: clientId, step: 2, data: Buffer.from('two').toString('base64url') })
    await client.next('secure.handshake')
    const relay = { connectionId, targetDeviceId: hostId, counter: 0, ciphertext: Buffer.from('opaque').toString('base64url') }
    client.send('relay', relay)
    const forwarded = await host.next('relay')
    expect(forwarded.payload).toEqual(relay)
    client.send('relay', relay)
    await expect(client.closed).resolves.toMatchObject({ code: 4001 })
    host.ws.close()
  }, 10_000)

  it('rejects cross-account connections and closes revoked devices', async () => {
    active = await setup()
    const otherClientId = '20000000-0000-4000-8000-000000000003'
    const other = await active.store.register('account-b', testDevice('client', otherClientId, 3))
    await active.open(active.host, 'host')
    const socket = new WebSocket(`ws://127.0.0.1:${(active.server.address() as any).port}/ws/v1/connect`)
    await once(socket, 'open')
    const client = new FrameClient(socket)
    client.send('hello', { role: 'client', deviceId: otherClientId, accessToken: other.accessToken, protocols: [1], capabilities: ['transport.relay'] })
    await client.next('hello.ack')
    client.send('connect.request', { hostDeviceId: hostId, preferredTransports: ['relay'] })
    await expect(client.closed).resolves.toMatchObject({ code: 4001 })

    const hostSocket = await active.open(active.host, 'host')
    await active.store.revokeSelf(hostId)
    await expect(hostSocket.closed).resolves.toMatchObject({ code: 4004 })
  }, 10_000)

  it('does not let a replaced hello steal or close the new peer', async () => {
    active = await setup()
    let arrivals = 0
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const originalTouch = active.store.touch.bind(active.store)
    active.store.touch = async (id, version, harnessVersion) => {
      await originalTouch(id, version, harnessVersion)
      arrivals += 1
      await gate
    }
    const url = `ws://127.0.0.1:${(active.server.address() as any).port}/ws/v1/connect`
    const first = new WebSocket(url), second = new WebSocket(url)
    await Promise.all([once(first, 'open'), once(second, 'open')])
    const payload = { role: 'host', deviceId: hostId, accessToken: active.host.accessToken, protocols: [1], capabilities: ['transport.relay'] }
    first.send(JSON.stringify(createControlFrame('hello', payload)))
    second.send(JSON.stringify(createControlFrame('hello', payload)))
    const deadline = Date.now() + 2000
    while (arrivals < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
    expect(arrivals).toBe(2)
    release()
    await new Promise(resolve => setTimeout(resolve, 50))
    const current = active.gateway.peers.get(hostId)
    expect(current).toBeDefined()
    expect(current!.ws.readyState).toBe(WebSocket.OPEN)
    expect([first, second].filter(socket => socket.readyState === WebSocket.OPEN)).toHaveLength(1)
    first.terminate()
    second.terminate()
  }, 10_000)
})

