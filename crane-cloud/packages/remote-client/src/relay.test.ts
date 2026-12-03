/**
 * Relay 传输集成测试：起一个真实的 WebSocket 协调器替身，
 * 走完整 hello → connect → Noise → relay 状态机。
 *
 * 协调器替身只做转发，不解析密文，与生产 `RemoteGateway` 的职责一致。
 */
import { createServer } from 'node:http'
import { once } from 'node:events'
import { WebSocketServer, type WebSocket } from 'ws'
import { afterEach, describe, expect, it } from 'vitest'
import {
  connectAcceptedPayloadSchema,
  connectRequestPayloadSchema,
  createControlFrame,
  decodeControlFrame,
  encodeControlFrame,
  helloAckPayloadSchema,
  helloPayloadSchema,
  relayPayloadSchema,
  secureHandshakePayloadSchema,
} from '@dsh-remote/protocol'
import { RelayChannel, RelayChannelError } from './relay.js'
import { generateKeyPair, fromBase64Url, toBase64Url } from './crypto.js'
import { NoiseIkSession, createNoisePrologue } from './noise.js'

const HOST_DEVICE = 'host-1'
const CLIENT_DEVICE = 'client-1'

interface FakeCoordinator {
  url: string
  close: () => Promise<void>
  /** 记录 Host 收到的明文，用于断言业务帧确实送达。 */
  received: string[]
}

/**
 * 启动一个最小协调器：它扮演 Host，完成 hello/connect/Noise 并回显 relay。
 */
async function startCoordinator(options: { rejectHello?: boolean } = {}): Promise<FakeCoordinator> {
  const server = createServer()
  const wss = new WebSocketServer({ server })
  const received: string[] = []
  const hostKeys = generateKeyPair()

  wss.on('connection', (ws: WebSocket) => {
    let connectionId: string | undefined
    let noise: NoiseIkSession | undefined

    ws.on('message', (raw: unknown) => {
      const frame = decodeControlFrame(String(raw))

      if (frame.type === 'hello') {
        helloPayloadSchema.parse(frame.payload)
        if (options.rejectHello) {
          ws.send(encodeControlFrame(createControlFrame('error', { code: 'AUTH_INVALID', message: 'AUTH_INVALID' })))
          return
        }
        ws.send(encodeControlFrame(createControlFrame('hello.ack', {
          protocol: 1,
          serverVersion: 'fake/0.1.0',
          connectionSessionId: 'sess-1',
          heartbeatIntervalMs: 25_000,
          maxControlFrameBytes: 64 * 1024,
          maxRelayFrameBytes: 1024 * 1024,
        })))
        return
      }

      if (frame.type === 'connect.request') {
        const request = connectRequestPayloadSchema.parse(frame.payload)
        if (request.hostDeviceId !== HOST_DEVICE) {
          ws.send(encodeControlFrame(createControlFrame('error', { code: 'DEVICE_NOT_FOUND', message: 'DEVICE_NOT_FOUND' })))
          return
        }
        connectionId = 'conn-1'
        ws.send(encodeControlFrame(createControlFrame('connect.accepted', {
          connectionId,
          relayEndpoint: 'ws://relay.test',
          relayTicket: 'ticket',
          relayNodeId: 'node-1',
          relayEpoch: 1,
        })))
        return
      }

      if (frame.type === 'secure.handshake') {
        const payload = secureHandshakePayloadSchema.parse(frame.payload)
        if (payload.step !== 1 || connectionId === undefined) return
        noise = new NoiseIkSession({
          role: 'responder',
          localPrivateKey: hostKeys.privateKey,
          localPublicKey: hostKeys.publicKey,
          remotePublicKey: HOST_CLIENT_KEY.publicKey,
          prologue: createNoisePrologue(connectionId, HOST_DEVICE, CLIENT_DEVICE),
        })
        noise.readHandshake(fromBase64Url(payload.data))
        ws.send(encodeControlFrame(createControlFrame('secure.handshake', {
          connectionId,
          targetDeviceId: CLIENT_DEVICE,
          step: 2,
          data: toBase64Url(noise.writeHandshake()),
        })))
        return
      }

      if (frame.type === 'relay' && noise) {
        const payload = relayPayloadSchema.parse(frame.payload)
        const plaintext = new TextDecoder().decode(noise.decrypt(fromBase64Url(payload.ciphertext)))
        received.push(plaintext)
        // 回显，验证反向通道。
        ws.send(encodeControlFrame(createControlFrame('relay', {
          connectionId: payload.connectionId,
          targetDeviceId: CLIENT_DEVICE,
          counter: payload.counter + 1,
          ciphertext: toBase64Url(noise.encrypt(new TextEncoder().encode(`echo:${plaintext}`))),
        })))
      }
    })
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing port')

  // 协调器替身用 hostKeys 冒充 Host，客户端必须信任这个公钥。
  HOST_CLIENT_KEY.hostIdentityKey = hostKeys.publicKey

  return {
    url: `ws://127.0.0.1:${address.port}`,
    received,
    close: async () => {
      for (const client of wss.clients) client.terminate()
      await new Promise<void>(resolve => wss.close(() => resolve()))
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}

/** 客户端身份与"Host 信任的客户端公钥"在测试内共享。 */
const HOST_CLIENT_KEY: { publicKey: string; hostIdentityKey?: string } = { publicKey: '' }
const clientKeys = generateKeyPair()
HOST_CLIENT_KEY.publicKey = clientKeys.publicKey

describe('RelayChannel', () => {
  let coordinator: FakeCoordinator | undefined
  afterEach(async () => {
    await coordinator?.close()
    coordinator = undefined
  })

  it('completes the handshake and carries messages both ways', async () => {
    coordinator = await startCoordinator()
    const channel = await RelayChannel.connect({
      url: coordinator.url,
      accessToken: 'device-token',
      deviceId: CLIENT_DEVICE,
      privateKey: clientKeys.privateKey,
      publicKey: clientKeys.publicKey,
      hostDeviceId: HOST_DEVICE,
      hostIdentityKey: HOST_CLIENT_KEY.hostIdentityKey!,
    })
    expect(channel.connectionId).toBe('conn-1')

    const echoed: string[] = []
    channel.onMessage(payload => echoed.push(new TextDecoder().decode(payload)))

    channel.send(new TextEncoder().encode('session/new'))
    await waitFor(() => echoed.length === 1)

    expect(coordinator.received).toEqual(['session/new'])
    expect(echoed).toEqual(['echo:session/new'])
    channel.close()
  })

  it('surfaces a coordinator rejection instead of hanging', async () => {
    coordinator = await startCoordinator({ rejectHello: true })
    await expect(RelayChannel.connect({
      url: coordinator.url,
      accessToken: 'bad',
      deviceId: CLIENT_DEVICE,
      privateKey: clientKeys.privateKey,
      publicKey: clientKeys.publicKey,
      hostDeviceId: HOST_DEVICE,
      hostIdentityKey: HOST_CLIENT_KEY.hostIdentityKey!,
    })).rejects.toThrow(RelayChannelError)
  })

  it('times out when the coordinator never answers', async () => {
    const server = createServer()
    const wss = new WebSocketServer({ server })
    // 接受连接但什么都不回。
    wss.on('connection', () => undefined)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing port')

    await expect(RelayChannel.connect({
      url: `ws://127.0.0.1:${address.port}`,
      accessToken: 't',
      deviceId: CLIENT_DEVICE,
      privateKey: clientKeys.privateKey,
      publicKey: clientKeys.publicKey,
      hostDeviceId: HOST_DEVICE,
      hostIdentityKey: HOST_CLIENT_KEY.hostIdentityKey!,
      handshakeTimeoutMs: 300,
    })).rejects.toMatchObject({ code: 'HANDSHAKE_TIMEOUT' })

    for (const client of wss.clients) client.terminate()
    await new Promise<void>(resolve => wss.close(() => resolve()))
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
})

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('condition not met in time')
}
