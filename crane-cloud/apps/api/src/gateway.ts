import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import {
  createControlFrame,
  decodeControlFrame,
  MAX_CONTROL_FRAME_BYTES,
  MAX_RELAY_FRAME_BYTES,
  type ControlFrame,
  type HelloPayload,
  type ConnectRequestPayload,
  type SecureHandshakePayload,
  type RelayPayload,
} from '@dsh-remote/protocol'
import { ApiError } from './errors.js'
import type { RemoteStore } from './store/types.js'

type Peer = {
  ws: WebSocket
  id: string
  accountId: string
  role: 'host' | 'client'
  capabilities: string[]
  lastPong: number
  pendingNonces: string[]
  windowStartedAt: number
  frameCount: number
  frameBytes: number
}
type Link = {
  id: string
  host: string
  client: string
  stage: 'pending' | 'accepted' | 'handshake' | 'ready'
  createdAt: number
  counters: Map<string, number>
}

/** Single-instance P0 coordinator. Relay ciphertext is never persisted or logged. */
export class RemoteGateway {
  readonly peers = new Map<string, Peer>()
  private readonly links = new Map<string, Link>()
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_RELAY_FRAME_BYTES, perMessageDeflate: false })
  private readonly heartbeat: NodeJS.Timeout

  constructor(
    server: Server,
    private readonly store: RemoteStore,
    private readonly publicOrigin: string,
    /** 账号停用后必须拒绝建立新的 Remote 连接。 */
    private readonly isAccountSuspended?: (accountId: string) => Promise<boolean>,
    /** 可选日志：断连原因必须可观测，否则线上只能靠猜。 */
    private readonly log?: { warn: (message: string, fields?: Record<string, unknown>) => void },
  ) {
    store.onInvalidate = id => this.disconnect(id, 'DEVICE_REVOKED')
    server.on('upgrade', (request, socket, head) => {
      const origin = request.headers.origin
      if (request.url !== '/ws/v1/connect' || (origin && origin !== publicOrigin) || this.wss.clients.size >= 1024) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return
      }
      this.wss.handleUpgrade(request, socket, head, ws => this.accept(ws))
    })
    this.heartbeat = setInterval(() => this.tick(), 25_000)
    this.heartbeat.unref()
  }

  isOnline(deviceId: string): boolean {
    return this.peers.has(deviceId)
  }

  private send(peer: Peer, frame: ControlFrame): void {
    if (peer.ws.readyState !== WebSocket.OPEN) return
    if (peer.ws.bufferedAmount > 4 * MAX_RELAY_FRAME_BYTES) {
      this.disconnect(peer.id, 'SLOW_CONSUMER')
      return
    }
    peer.ws.send(JSON.stringify(frame))
  }

  private dropLink(link: Link, code: string): void {
    this.links.delete(link.id)
    for (const id of [link.host, link.client]) {
      const peer = this.peers.get(id)
      if (peer) this.send(peer, createControlFrame('error', { code, message: code, connectionId: link.id, retryable: true }))
    }
  }

  disconnect(deviceId: string, code: string): void {
    const peer = this.peers.get(deviceId)
    this.peers.delete(deviceId)
    let dropped = 0
    for (const link of [...this.links.values()]) {
      if (link.host === deviceId || link.client === deviceId) {
        this.dropLink(link, code)
        dropped += 1
      }
    }
    if (!peer) return
    // 断连必须留痕：否则"设备显示在线但连不上"这类问题在服务端完全不可观测。
    this.log?.warn('gateway disconnect', {
      device: deviceId.slice(0, 8),
      role: peer.role,
      code,
      linksDropped: dropped,
      idleMs: Date.now() - peer.lastPong,
    })
    const closeCode = code === 'CONNECTION_REPLACED' ? 4003 : code === 'DEVICE_REVOKED' ? 4004 : 4001
    peer.ws.close(closeCode, code)
    const timer = setTimeout(() => peer.ws.terminate(), 2000)
    timer.unref()
  }

  /** 停用账号时立即断开该账号名下所有设备连接。 */
  disconnectAccount(accountId: string, closeCode: number, reason: string): number {
    let closed = 0
    for (const peer of [...this.peers.values()]) {
      if (peer.accountId !== accountId) continue
      this.disconnect(peer.id, reason)
      if (peer.ws.readyState === WebSocket.OPEN) peer.ws.close(closeCode, reason)
      closed += 1
    }
    return closed
  }

  private accept(ws: WebSocket): void {
    let peer: Peer | undefined
    let queue: Promise<void> = Promise.resolve()
    let state: 'awaiting_hello' | 'authenticated' | 'closed' = 'awaiting_hello'
    const deadline = setTimeout(() => {
      if (state !== 'awaiting_hello') return
      state = 'closed'
      ws.close(4001, 'CONNECTION_FAILED')
    }, 5000)
    deadline.unref()

    ws.on('message', (raw, binary) => {
      if (state === 'closed') return
      const execute = async () => {
        if (binary) throw new ApiError('INVALID_MESSAGE')
        const frame = decodeControlFrame(raw.toString())
        if (state === 'awaiting_hello') {
          if (frame.type !== 'hello') throw new ApiError('AUTH_REQUIRED', 401)
          const authenticatedPeer = await this.authenticate(ws, frame.payload as HelloPayload)
          state = 'authenticated'
          clearTimeout(deadline)
          // Never resolve this socket's identity through the map: a newer hello
          // for the same device may have replaced it while authentication awaited.
          if (this.peers.get(authenticatedPeer.id) !== authenticatedPeer) throw new ApiError('CONNECTION_REPLACED')
          peer = authenticatedPeer
          return
        }
        if (!peer || this.peers.get(peer.id) !== peer) throw new ApiError('AUTH_INVALID', 401)
        await this.store.get(peer.id)
        this.checkRate(peer, raw.toString().length)
        await this.handle(peer, frame)
      }
      const next = queue.then(execute).catch(error => {
        const code = error instanceof ApiError ? error.code : 'INVALID_MESSAGE'
        if (peer) this.disconnect(peer.id, code)
        else {
          state = 'closed'
          clearTimeout(deadline)
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(createControlFrame('error', { code, message: code, retryable: false })))
          ws.close(4001, code)
        }
      })
      queue = next
    })
    ws.on('close', () => {
      state = 'closed'
      clearTimeout(deadline)
      if (peer && this.peers.get(peer.id) === peer) this.disconnect(peer.id, 'CONNECTION_FAILED')
    })
    ws.on('error', () => undefined)
  }

  private async authenticate(ws: WebSocket, payload: HelloPayload): Promise<Peer> {
    const device = await this.store.authenticate(payload.accessToken)
    if (device.descriptor.deviceId !== payload.deviceId || device.descriptor.role !== payload.role) throw new ApiError('AUTH_INVALID', 401)
    if (!payload.protocols.includes(1)) throw new ApiError('UNSUPPORTED_VERSION')
    if (this.isAccountSuspended && await this.isAccountSuspended(device.ownerAccount)) {
      throw new ApiError('ACCOUNT_SUSPENDED', 403)
    }
    const peer: Peer = {
      ws,
      id: device.descriptor.deviceId,
      accountId: device.ownerAccount,
      role: device.descriptor.role,
      capabilities: payload.capabilities.includes('transport.relay') ? ['transport.relay'] : [],
      lastPong: Date.now(),
      pendingNonces: [],
      windowStartedAt: Date.now(),
      frameCount: 0,
      frameBytes: 0,
    }
    await this.store.touch(peer.id, payload.clientVersion, payload.harnessVersion)
    this.disconnect(device.descriptor.deviceId, 'CONNECTION_REPLACED')
    this.peers.set(peer.id, peer)
    this.send(peer, createControlFrame('hello.ack', {
      protocol: 1,
      serverVersion: 'crane-cloud/0.1.0',
      connectionSessionId: randomUUID(),
      heartbeatIntervalMs: 25_000,
      maxControlFrameBytes: MAX_CONTROL_FRAME_BYTES,
      maxRelayFrameBytes: MAX_RELAY_FRAME_BYTES,
      capabilities: peer.capabilities,
      webrtcEnabled: false,
      webrtcFallbackTimeoutMs: 12_000,
    }))
    return peer
  }

  private checkRate(peer: Peer, bytes: number): void {
    const now = Date.now()
    if (now - peer.windowStartedAt >= 1000) {
      peer.windowStartedAt = now
      peer.frameCount = 0
      peer.frameBytes = 0
    }
    peer.frameCount += 1
    peer.frameBytes += bytes
    if (peer.frameCount > 120 || peer.frameBytes > 16 * MAX_RELAY_FRAME_BYTES) {
      throw new ApiError('RATE_LIMITED', 429, true)
    }
  }

  private async handle(peer: Peer, frame: ControlFrame): Promise<void> {
    const payload = frame.payload as Record<string, any>
    if (frame.type === 'ping') {
      this.send(peer, createControlFrame('pong', { nonce: payload.nonce }))
      return
    }
    if (frame.type === 'pong') {
      const index = peer.pendingNonces.indexOf(payload.nonce)
      if (index >= 0) {
        peer.lastPong = Date.now()
        peer.pendingNonces.splice(0, index + 1)
      }
      return
    }
    if (frame.type === 'connect.request') {
      await this.connect(peer, frame.payload as ConnectRequestPayload)
      return
    }
    const connectionId = payload.connectionId
    const link = typeof connectionId === 'string' ? this.links.get(connectionId) : undefined
    if (!link || (peer.id !== link.host && peer.id !== link.client)) throw new ApiError('CONNECTION_NOT_FOUND', 404)
    const otherId = peer.id === link.host ? link.client : link.host
    const other = this.peers.get(otherId)
    if (!other) throw new ApiError('CONNECTION_FAILED')

    if (frame.type === 'connect.accepted' || frame.type === 'connect.rejected') {
      if (peer.id !== link.host || link.stage !== 'pending') throw new ApiError('INVALID_MESSAGE')
      if (frame.type === 'connect.rejected') this.links.delete(link.id)
      else link.stage = 'accepted'
      this.send(other, frame)
      return
    }
    if (payload.targetDeviceId !== otherId || link.stage === 'pending') throw new ApiError('CONNECTION_NOT_FOUND', 404)
    if (frame.type === 'transport.selected') {
      // Native clients may explicitly select Relay before starting Noise.
      if (peer.id !== link.client) return
      if (link.stage !== 'accepted' && link.stage !== 'handshake') throw new ApiError('INVALID_MESSAGE')
      if (payload.transport !== 'relay') throw new ApiError('CAPABILITY_NOT_SUPPORTED')
      this.send(other, frame)
      return
    }
    if (frame.type === 'secure.handshake') {
      const step = (frame.payload as SecureHandshakePayload).step
      if (step === 1 && peer.id === link.client && link.stage === 'accepted') link.stage = 'handshake'
      else if (step === 2 && peer.id === link.host && link.stage === 'handshake') link.stage = 'ready'
      else throw new ApiError('INVALID_MESSAGE')
    } else if (frame.type === 'relay') {
      const counter = (frame.payload as RelayPayload).counter
      if (link.stage !== 'ready' || counter <= (link.counters.get(peer.id) ?? -1)) throw new ApiError('INVALID_MESSAGE')
      link.counters.set(peer.id, counter)
    } else {
      // P0 is Relay-only. Do not coordinate unimplemented WebRTC signaling or lease upgrades.
      throw new ApiError('CAPABILITY_NOT_SUPPORTED')
    }
    this.send(other, frame)
  }

  private async connect(peer: Peer, request: ConnectRequestPayload): Promise<void> {
    if (peer.role !== 'client') throw new ApiError('MEMBERSHIP_REQUIRED', 403)
    if (!request.preferredTransports.includes('relay') || !peer.capabilities.includes('transport.relay')) {
      throw new ApiError('CAPABILITY_NOT_SUPPORTED')
    }
    const host = this.peers.get(request.hostDeviceId)
    if (!host || host.role !== 'host' || !host.capabilities.includes('transport.relay')) {
      this.send(peer, createControlFrame('error', { code: 'HOST_OFFLINE', message: 'HOST_OFFLINE', retryable: true }))
      return
    }
    await this.store.getAuthorized(peer.id, host.id)
    for (const old of [...this.links.values()]) {
      if (old.client === peer.id) this.dropLink(old, 'CONNECTION_REPLACED')
    }
    if ([...this.links.values()].filter(link => link.client === peer.id).length >= 32) throw new ApiError('RATE_LIMITED', 429, true)
    const link: Link = {
      id: randomUUID(), host: host.id, client: peer.id, stage: 'pending', createdAt: Date.now(), counters: new Map(),
    }
    this.links.set(link.id, link)
    const client = await this.store.get(peer.id)
    this.send(host, createControlFrame('connect.incoming', {
      connectionId: link.id,
      clientDeviceId: peer.id,
      clientIdentityKey: client.descriptor.identityKey,
      authorization: 'account',
      preferredTransports: ['relay'],
    }))
  }

  private tick(): void {
    const now = Date.now()
    for (const peer of [...this.peers.values()]) {
      if (now - peer.lastPong > 75_000) {
        this.disconnect(peer.id, 'CONNECTION_FAILED')
        continue
      }
      const nonce = randomUUID()
      peer.pendingNonces.push(nonce)
      if (peer.pendingNonces.length > 2) peer.pendingNonces.shift()
      this.send(peer, createControlFrame('ping', { nonce }))
    }
    for (const link of [...this.links.values()]) {
      if (link.stage !== 'ready' && now - link.createdAt > 30_000) this.dropLink(link, 'CONNECTION_FAILED')
    }
  }

  close(): void {
    clearInterval(this.heartbeat)
    /**
     * 4009 + 'server shutdown' 是 remote-protocol 约定的"计划内维护"语义
     * （见 packages/remote-protocol/src/close-semantics.ts）：
     * `isServerShutdownClose()` 要求 code ∈ {4009,4001,1013} 且 reason 精确等于
     * 'server shutdown'。客户端据此保留租约并在抖动窗口后重连。
     *
     * 不要换成 1012 之类的通用码：那样 isServerShutdownClose() 会返回 false，
     * 客户端会当成普通瞬时断开，丢掉会话保留与抖动退避。
     */
    for (const peer of this.peers.values()) {
      try {
        peer.ws.close(4009, 'server shutdown')
      } catch {
        peer.ws.terminate()
      }
    }
    this.peers.clear()
    this.links.clear()
    this.wss.close()
  }
}
