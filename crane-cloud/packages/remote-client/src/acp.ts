/**
 * 云端作为受限 Remote Client 的 ACP 调用层。
 *
 * **必须使用 DSH Remote 标准消息信封**，不能发扁平 JSON：
 * 桌面端 `rpcPeer` 只接受 `{v,id,type:'rpc.request',timestamp,payload:{method,params}}`，
 * 收到其它形状会返回 `INVALID_MESSAGE` 并**丢弃整条 Noise 隧道**，
 * 表现为"连上就掉线"，极难定位。
 *
 * 流式事件由 Host 以 `agent.acp.frame` 事件推送，data 形状为
 * `{ streamId, frame: { method, params } }`。
 */
import {
  createRpcRequest,
  parseRemoteMessage,
  type RemoteMessage,
} from '@dsh-remote/protocol'
import type { RelayChannel } from './relay.js'

export interface AcpRpcOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

/** 桌面端会推送的事件。 */
export type AcpEvent =
  | { kind: 'frame'; streamId: string; method: string; params: unknown }
  | { kind: 'stream.closed'; streamId: string }

const DEFAULT_TIMEOUT_MS = 120_000

export class AcpError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'AcpError'
  }
}

/**
 * 一条 ACP 连接。所有请求复用同一个 Relay 通道，
 * 用消息 id 关联响应，用 streamId 关联流式帧。
 */
export class AcpClient {
  private nextId = 0
  private readonly pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer?: NodeJS.Timeout }>()
  private readonly listeners = new Set<(event: AcpEvent) => void>()
  private closed = false

  constructor(private readonly channel: RelayChannel) {
    this.channel.onMessage(payload => this.handle(payload))
  }

  onEvent(listener: (event: AcpEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /**
   * 发起一次 ACP 调用。
   *
   * 桌面端只允许通过 `agent.acp.call` 这层 RPC 转发 ACP 方法，
   * 真正的 ACP 方法名放在 `params.method` 里（见 apps/desktop/src/remote-host/rpcPeer.ts）。
   */
  async call(method: string, params: Record<string, unknown>, options: AcpRpcOptions = {}): Promise<unknown> {
    if (this.closed) throw new AcpError('CHANNEL_CLOSED', 'The ACP channel is closed.')
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const message = createRpcRequest('agent.acp.call', { method, params }, `rpc_${++this.nextId}`)
    const id = message.id

    const response = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new AcpError('RPC_TIMEOUT', `ACP call ${method} timed out.`))
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
    })

    const onAbort = () => {
      const entry = this.pending.get(id)
      if (!entry) return
      this.pending.delete(id)
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(new AcpError('RPC_ABORTED', `ACP call ${method} was aborted.`))
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    this.channel.send(new TextEncoder().encode(JSON.stringify(message)))

    try {
      return await response
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const [id, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(new AcpError('CHANNEL_CLOSED', 'The ACP channel is closed.'))
      this.pending.delete(id)
    }
    this.channel.close()
  }

  private handle(payload: Uint8Array): void {
    let message: RemoteMessage
    try {
      message = parseRemoteMessage(JSON.parse(new TextDecoder().decode(payload)))
    } catch {
      // 不是标准信封：忽略，不要因此断开隧道。
      return
    }

    if (message.type === 'rpc.response') {
      const body = message.payload as { requestId?: unknown; result?: unknown }
      if (typeof body.requestId !== 'string') return
      const entry = this.pending.get(body.requestId)
      if (!entry) return
      this.pending.delete(body.requestId)
      if (entry.timer) clearTimeout(entry.timer)
      entry.resolve(body.result)
      return
    }

    if (message.type === 'rpc.error') {
      const body = message.payload as { requestId?: unknown; code?: unknown; message?: unknown }
      if (typeof body.requestId !== 'string') return
      const entry = this.pending.get(body.requestId)
      if (!entry) return
      this.pending.delete(body.requestId)
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(new AcpError(
        typeof body.code === 'string' ? body.code : 'RPC_FAILED',
        typeof body.message === 'string' ? body.message : 'ACP call failed.',
      ))
      return
    }

    if (message.type === 'event') {
      const body = message.payload as { event?: unknown; data?: unknown }
      if (body.event !== 'agent.acp.frame') return
      const data = body.data as { streamId?: unknown; frame?: unknown } | undefined
      if (typeof data?.streamId !== 'string') return
      const frame = data.frame as { method?: unknown; params?: unknown } | undefined
      if (typeof frame?.method !== 'string') return
      this.emit({ kind: 'frame', streamId: data.streamId, method: frame.method, params: frame.params })
    }
  }

  private emit(event: AcpEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}
