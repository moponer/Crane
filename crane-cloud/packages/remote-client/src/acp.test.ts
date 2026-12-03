import { describe, expect, it, vi } from 'vitest'
import { createRpcError, createRpcResponse, createEvent } from '@dsh-remote/protocol'
import { AcpClient, AcpError, type AcpEvent } from './acp.js'
import type { RelayChannel } from './relay.js'

/**
 * 假的 Relay 通道：记录发出去的明文，并能把"来自 Host"的标准信封注入回来。
 * 这里刻意使用真实信封格式，因为桌面端只认这一种。
 */
class FakeChannel {
  readonly sent: Array<Record<string, unknown>> = []
  private listeners = new Set<(payload: Uint8Array) => void>()
  closed = false

  onMessage(listener: (payload: Uint8Array) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  send(plaintext: Uint8Array): void {
    this.sent.push(JSON.parse(new TextDecoder().decode(plaintext)))
  }

  close(): void {
    this.closed = true
  }

  inject(message: unknown): void {
    const payload = new TextEncoder().encode(JSON.stringify(message))
    for (const listener of this.listeners) listener(payload)
  }

  /** 发出去的 RPC 请求 id。 */
  requestId(index = 0): string {
    return this.sent[index]!.id as string
  }

  /** 发出去的 ACP 方法名（在 agent.acp.call 的 params.method 里）。 */
  method(index = 0): string | undefined {
    const payload = this.sent[index]!.payload as { method?: string; params?: { method?: string } }
    return payload?.params?.method
  }
}

function setup() {
  const channel = new FakeChannel()
  const client = new AcpClient(channel as unknown as RelayChannel)
  return { channel, client }
}

describe('AcpClient', () => {
  it('wraps every call in agent.acp.call with the DSH Remote envelope', async () => {
    const { channel, client } = setup()
    const promise = client.call('session/new', { backend: 'crane', cwd: 'crane:cwd:abc' })

    const envelope = channel.sent[0]!
    // 桌面端只接受这个形状；发扁平 JSON 会被丢弃整条隧道。
    expect(envelope).toMatchObject({ v: 1, type: 'rpc.request' })
    expect(typeof envelope.id).toBe('string')
    expect(typeof envelope.timestamp).toBe('number')
    expect(envelope.payload).toEqual({
      method: 'agent.acp.call',
      params: { method: 'session/new', params: { backend: 'crane', cwd: 'crane:cwd:abc' } },
    })

    channel.inject(createRpcResponse(channel.requestId(), { sessionId: 'crane:sess-1' }))
    await expect(promise).resolves.toEqual({ sessionId: 'crane:sess-1' })
    client.close()
  })

  it('rejects with the Host error code', async () => {
    const { channel, client } = setup()
    const promise = client.call('session/prompt', {})
    channel.inject(createRpcError(channel.requestId(), 'PROMPT_IN_PROGRESS', 'busy'))
    await expect(promise).rejects.toMatchObject({ code: 'PROMPT_IN_PROGRESS' })
    client.close()
  })

  it('correlates concurrent calls independently', async () => {
    const { channel, client } = setup()
    const first = client.call('dsh/workspaceList', { backend: 'crane' })
    const second = client.call('dsh/sessionList', { backend: 'crane', path: 'w' })

    const [a, b] = [channel.requestId(0), channel.requestId(1)]
    // 故意乱序回包，验证不会串。
    channel.inject(createRpcResponse(b!, { items: ['second'] }))
    channel.inject(createRpcResponse(a!, { items: ['first'] }))

    await expect(first).resolves.toEqual({ items: ['first'] })
    await expect(second).resolves.toEqual({ items: ['second'] })
    client.close()
  })

  it('forwards agent.acp.frame events and ignores other events', async () => {
    const { channel, client } = setup()
    const events: AcpEvent[] = []
    client.onEvent(event => events.push(event))

    channel.inject(createEvent('agent.acp.frame', {
      streamId: 'session:sess-1',
      frame: { method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk' } } },
    }))
    // 其它事件不应被当成 ACP 帧。
    channel.inject(createEvent('agent.acp.catalog.changed', {}))

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'frame', streamId: 'session:sess-1', method: 'session/update' })
    client.close()
  })

  it('ignores malformed payloads without crashing', async () => {
    const { channel, client } = setup()
    const events: AcpEvent[] = []
    client.onEvent(event => events.push(event))

    const bad = new TextEncoder().encode('not json')
    ;(channel as unknown as { listeners: Set<(p: Uint8Array) => void> }).listeners.forEach(l => l(bad))

    expect(events).toHaveLength(0)
    client.close()
  })

  it('times out an unanswered RPC', async () => {
    const { client } = setup()
    await expect(client.call('session/new', {}, { timeoutMs: 50 })).rejects.toMatchObject({ code: 'RPC_TIMEOUT' })
    client.close()
  })

  it('aborts an in-flight RPC via signal', async () => {
    const { client } = setup()
    const controller = new AbortController()
    const promise = client.call('session/prompt', {}, { signal: controller.signal, timeoutMs: 5_000 })
    controller.abort()
    await expect(promise).rejects.toMatchObject({ code: 'RPC_ABORTED' })
    client.close()
  })

  it('rejects pending calls when closed', async () => {
    const { client } = setup()
    const promise = client.call('session/prompt', {}, { timeoutMs: 5_000 })
    client.close()
    await expect(promise).rejects.toMatchObject({ code: 'CHANNEL_CLOSED' })
    await expect(client.call('session/new', {})).rejects.toBeInstanceOf(AcpError)
  })
})
