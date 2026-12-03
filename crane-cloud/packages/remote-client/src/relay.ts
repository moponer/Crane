/**
 * 云端作为受限 Remote Client 的 Relay 传输。
 *
 * 只走 Relay，不协商 WebRTC/LAN/P2P：云端是服务端进程，没有 RTCPeerConnection，
 * 也不需要低延迟路径。`preferredTransports: ['relay']` 明确表达这一点。
 *
 * 状态机（与 desktop `remote-host` 对端一致）：
 *   open → hello → hello.ack → connect.request → connect.accepted
 *        → secure.handshake(1/2) → relay 双向
 */
import { WebSocket, type RawData } from 'ws'
import {
  connectAcceptedPayloadSchema,
  controlErrorPayloadSchema,
  createControlFrame,
  decodeControlFrame,
  encodeControlFrame,
  helloAckPayloadSchema,
  relayPayloadSchema,
  secureHandshakePayloadSchema,
  type ControlFrame,
} from '@dsh-remote/protocol'
import { NoiseIkSession, createNoisePrologue, toBase64Url, fromBase64Url } from './crypto.js'

export interface RelayClientOptions {
  /** 协调器地址，例如 wss://hermix.cssso.com/ws/v1/connect */
  url: string
  accessToken: string
  deviceId: string
  /** 本端（云端 Worker）的 X25519 身份密钥。 */
  privateKey: string
  publicKey: string
  /** 目标 Host 的 deviceId 与其 identityKey（由 /api/v1/devices/:id 取得）。 */
  hostDeviceId: string
  hostIdentityKey: string
  clientVersion?: string
  handshakeTimeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 30_000

export class RelayChannelError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'RelayChannelError'
  }
}

/** 一条已建立的安全通道。 */
export class RelayChannel {
  private readonly listeners = new Set<(payload: Uint8Array) => void>()
  private closed = false

  constructor(
    private readonly ws: WebSocket,
    private readonly noise: NoiseIkSession,
    readonly connectionId: string,
    private readonly targetDeviceId: string,
  ) {}

  private sendCounter = 0

  static async connect(options: RelayClientOptions): Promise<RelayChannel> {
    const timeoutMs = options.handshakeTimeoutMs ?? DEFAULT_TIMEOUT_MS
    const ws = new WebSocket(options.url)
    return withTimeout(negotiate(ws, options), timeoutMs, () => {
      ws.terminate()
      throw new RelayChannelError('HANDSHAKE_TIMEOUT', 'Relay handshake timed out.')
    })
  }

  onMessage(listener: (payload: Uint8Array) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  send(plaintext: Uint8Array): void {
    if (this.closed) throw new RelayChannelError('CHANNEL_CLOSED', 'The relay channel is closed.')
    const ciphertext = this.noise.encrypt(plaintext)
    this.sendCounter += 1
    this.ws.send(encodeControlFrame(createControlFrame('relay', {
      connectionId: this.connectionId,
      targetDeviceId: this.targetDeviceId,
      counter: this.sendCounter,
      ciphertext: toBase64Url(ciphertext),
    })))
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.noise.destroy()
    try {
      this.ws.close(1000, 'client closing')
    } catch {
      this.ws.terminate()
    }
  }

  deliver(ciphertext: string): void {
    const plaintext = this.noise.decrypt(fromBase64Url(ciphertext))
    for (const listener of this.listeners) listener(plaintext)
  }

  markClosed(): void {
    this.closed = true
    this.noise.destroy()
  }
}

async function negotiate(ws: WebSocket, options: RelayClientOptions): Promise<RelayChannel> {
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', (error: Error) => reject(new RelayChannelError('CONNECTION_FAILED', String(error))))
  })

  // 1. hello：token 只放在帧里，不放 URL。
  ws.send(encodeControlFrame(createControlFrame('hello', {
    role: 'client',
    deviceId: options.deviceId,
    accessToken: options.accessToken,
    protocols: [1],
    capabilities: ['transport.relay'],
    ...(options.clientVersion ? { clientVersion: options.clientVersion } : {}),
  })))

  const ack = helloAckPayloadSchema.parse((await expectFrame(ws, 'hello.ack')).payload)
  if (ack.protocol !== 1) throw new RelayChannelError('UNSUPPORTED_VERSION', 'Coordinator protocol mismatch.')

  // 2. connect.request：只请求 relay。
  ws.send(encodeControlFrame(createControlFrame('connect.request', {
    hostDeviceId: options.hostDeviceId,
    preferredTransports: ['relay'],
  })))

  const accepted = connectAcceptedPayloadSchema.parse((await expectFrame(ws, 'connect.accepted')).payload)

  // 3. Noise IK：云端是 initiator，桌面 Host 是 responder。
  const noise = new NoiseIkSession({
    role: 'initiator',
    localPrivateKey: options.privateKey,
    localPublicKey: options.publicKey,
    remotePublicKey: options.hostIdentityKey,
    prologue: createNoisePrologue(accepted.connectionId, options.hostDeviceId, options.deviceId),
  })

  const channel = new RelayChannel(ws, noise, accepted.connectionId, options.hostDeviceId)
  ws.on('message', (raw: RawData) => {
    let frame: ControlFrame
    try {
      frame = decodeControlFrame(String(raw))
    } catch {
      return
    }
    if (frame.type === 'error') {
      channel.close()
      return
    }
    if (frame.type !== 'relay') return
    const payload = relayPayloadSchema.safeParse(frame.payload)
    if (!payload.success || payload.data.connectionId !== accepted.connectionId) return
    try {
      channel.deliver(payload.data.ciphertext)
    } catch {
      // 解密失败说明通道被篡改，直接断开而不是继续。
      channel.close()
    }
  })
  ws.on('close', () => channel.markClosed())

  ws.send(encodeControlFrame(createControlFrame('secure.handshake', {
    connectionId: accepted.connectionId,
    targetDeviceId: options.hostDeviceId,
    step: 1,
    data: toBase64Url(noise.writeHandshake()),
  })))

  const reply = secureHandshakePayloadSchema.parse((await expectFrame(ws, 'secure.handshake')).payload)
  if (reply.step !== 2) throw new RelayChannelError('INVALID_MESSAGE', 'Expected handshake step 2.')
  noise.readHandshake(fromBase64Url(reply.data))
  if (!noise.complete) throw new RelayChannelError('HANDSHAKE_INCOMPLETE', 'Noise handshake did not complete.')

  return channel
}

function expectFrame(ws: WebSocket, type: ControlFrame['type']): Promise<ControlFrame> {
  return new Promise((resolve, reject) => {
    const onMessage = (raw: RawData) => {
      let frame: ControlFrame
      try {
        frame = decodeControlFrame(String(raw))
      } catch (error) {
        cleanup()
        reject(new RelayChannelError('INVALID_MESSAGE', String(error)))
        return
      }
      if (frame.type === 'error') {
        const parsed = controlErrorPayloadSchema.safeParse(frame.payload)
        cleanup()
        reject(new RelayChannelError(parsed.success ? parsed.data.code : 'ERROR', 'Coordinator returned an error.'))
        return
      }
      if (frame.type !== type) return
      cleanup()
      resolve(frame)
    }
    const onClose = () => {
      cleanup()
      reject(new RelayChannelError('CONNECTION_CLOSED', 'Relay closed before the handshake finished.'))
    }
    const cleanup = () => {
      ws.off('message', onMessage)
      ws.off('close', onClose)
    }
    ws.on('message', onMessage)
    ws.on('close', onClose)
  })
}

function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => never): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        onTimeout()
      } catch (error) {
        reject(error)
      }
    }, ms)
    timer.unref?.()
    promise.then(
      value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) },
    )
  })
}
