import { describe, expect, it, vi, afterEach } from 'vitest'
import { createEvent, createRpcError, createRpcResponse } from '@dsh-remote/protocol'
import { CraneRemoteStepTransport } from './stepTransport.js'
import { AcpError } from './acp.js'
import { RelayChannel } from './relay.js'

/**
 * 用假通道替换真实 Relay，验证 stepTransport 的编排逻辑。
 *
 * 假 Host 按**真实协议**回包：
 * - RPC 用 `rpc.response` / `rpc.error`
 * - 流式用 `event(agent.acp.frame, { streamId, frame })`
 * - `sessionUpdate` 嵌在 `frame.params.update` 里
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

  /** 找到某个 ACP 方法的请求 id。 */
  rpcIdOf(method: string): string | undefined {
    for (const entry of this.sent) {
      const payload = entry.payload as { params?: { method?: string } } | undefined
      if (payload?.params?.method === method) return entry.id as string
    }
    return undefined
  }

  methodCalled(method: string): boolean {
    return this.rpcIdOf(method) !== undefined
  }
}

interface HostBehavior {
  accepted?: boolean
  duplicate?: boolean
  stopReason?: string
  chunks?: string[]
  workspaces?: Array<{ workspaceId: string }>
  failPrompt?: string
}

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.restoreAllMocks()
})

function setup(options: { host?: HostBehavior; overrides?: Record<string, unknown> } = {}) {
  const channel = new FakeChannel()
  vi.spyOn(RelayChannel, 'connect').mockResolvedValue(channel as unknown as RelayChannel)

  const transport = new CraneRemoteStepTransport({
    relayUrl: 'wss://relay.test',
    accessToken: 'device-token',
    deviceId: 'worker-1',
    privateKey: 'priv',
    publicKey: 'pub',
    defaultHostDeviceId: 'host-1',
    resolveHostIdentityKey: async () => 'host-key',
    resolveWorkspaceId: async () => 'crane:cwd:ws-1',
    stepTimeoutMs: 5_000,
    ...options.overrides,
  })

  const behavior = options.host ?? {}
  const answered = new Set<string>()
  const tick = setInterval(() => {
    // session/new
    const newRpc = channel.rpcIdOf('session/new')
    if (newRpc && !answered.has('new')) {
      answered.add('new')
      channel.inject(createRpcResponse(newRpc, { sessionId: 'crane:sess-1' }))
      return
    }
    // session/prompt
    const promptRpc = channel.rpcIdOf('session/prompt')
    if (promptRpc && !answered.has('prompt')) {
      answered.add('prompt')
      channel.inject(createRpcResponse(promptRpc, {
        accepted: behavior.accepted ?? true,
        ...(behavior.duplicate ? { duplicate: true } : {}),
        stopReason: behavior.stopReason ?? 'in_progress',
      }))
      if (!(behavior.accepted ?? true)) return

      if (behavior.failPrompt) {
        channel.inject(createEvent('agent.acp.frame', {
          streamId: 'session:sess-1',
          frame: {
            method: 'session/update',
            params: { sessionId: 'sess-1', update: { sessionUpdate: 'prompt_failed', code: behavior.failPrompt } },
          },
        }))
        return
      }
      for (const text of behavior.chunks ?? []) {
        channel.inject(createEvent('agent.acp.frame', {
          streamId: 'session:sess-1',
          frame: {
            method: 'session/update',
            params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
          },
        }))
      }
      channel.inject(createEvent('agent.acp.frame', {
        streamId: 'session:sess-1',
        frame: {
          method: 'session/update',
          params: { sessionId: 'sess-1', update: { sessionUpdate: 'prompt_completed', stopReason: 'end_turn' } },
        },
      }))
      clearInterval(tick)
    }
  }, 5)
  tick.unref?.()
  cleanups.push(() => clearInterval(tick))

  return { channel, transport }
}

const step = {
  runId: 'run-1',
  workflowId: 'wf-1',
  revision: 1,
  nodeId: 'node-1',
  prompt: 'summarize the repo',
}

describe('CraneRemoteStepTransport', () => {
  it('creates a session with cwd, sends an idempotent prompt and joins the text', async () => {
    const { channel, transport } = setup({ host: { chunks: ['hello ', 'world'] } })

    await expect(transport.dispatch(step, 'run-1:node-1')).resolves.toEqual({
      status: 'success',
      result: 'hello world',
    })

    const promptCall = channel.sent.find(entry => {
      const payload = entry.payload as { params?: { method?: string } }
      return payload?.params?.method === 'session/prompt'
    })!
    const acpParams = (promptCall.payload as { params: { params: Record<string, unknown> } }).params.params
    expect(acpParams).toMatchObject({
      backend: 'crane',
      sessionId: 'crane:sess-1',
      _meta: { clientRequestId: 'run-1:node-1' },
    })
    expect(channel.closed).toBe(true)
  })

  it('always passes cwd to session/new', async () => {
    const { channel, transport } = setup({ host: { chunks: ['ok'] } })
    await transport.dispatch(step, 'run-1:node-1')

    const newCall = channel.sent.find(entry => {
      const payload = entry.payload as { params?: { method?: string } }
      return payload?.params?.method === 'session/new'
    })!
    const acpParams = (newCall.payload as { params: { params: Record<string, unknown> } }).params.params
    expect(typeof acpParams.cwd).toBe('string')
  })

  it('falls back to the host workspace list when no cwd is configured', async () => {
    const channel = new FakeChannel()
    vi.spyOn(RelayChannel, 'connect').mockResolvedValue(channel as unknown as RelayChannel)
    const transport = new CraneRemoteStepTransport({
      relayUrl: 'wss://relay.test',
      accessToken: 't',
      deviceId: 'worker-1',
      privateKey: 'priv',
      publicKey: 'pub',
      defaultHostDeviceId: 'host-1',
      resolveHostIdentityKey: async () => 'host-key',
      // 故意不提供 resolveWorkspaceId
      stepTimeoutMs: 5_000,
    })

    const answered = new Set<string>()
    const tick = setInterval(() => {
      const listRpc = channel.rpcIdOf('dsh/workspaceList')
      if (listRpc && !answered.has('list')) {
        answered.add('list')
        // 桌面端真实返回裸数组，不是 { workspaces: [...] }。
        channel.inject(createRpcResponse(listRpc, [{ workspaceId: 'crane:cwd:from-host', path: 'crane:cwd:from-host', title: 'repo' }]))
        return
      }
      const newRpc = channel.rpcIdOf('session/new')
      if (newRpc && !answered.has('new')) {
        answered.add('new')
        channel.inject(createRpcResponse(newRpc, { sessionId: 'crane:sess-1' }))
        return
      }
      const promptRpc = channel.rpcIdOf('session/prompt')
      if (promptRpc && !answered.has('prompt')) {
        answered.add('prompt')
        channel.inject(createRpcResponse(promptRpc, { accepted: true }))
        channel.inject(createEvent('agent.acp.frame', {
          streamId: 'session:sess-1',
          frame: { method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } },
        }))
        channel.inject(createEvent('agent.acp.frame', {
          streamId: 'session:sess-1',
          frame: { method: 'session/update', params: { update: { sessionUpdate: 'prompt_completed' } } },
        }))
        clearInterval(tick)
      }
    }, 5)
    tick.unref?.()
    cleanups.push(() => clearInterval(tick))

    await expect(transport.dispatch(step, 'run-1:node-1')).resolves.toMatchObject({ result: 'ok' })
    const newCall = channel.sent.find(entry => {
      const payload = entry.payload as { params?: { method?: string } }
      return payload?.params?.method === 'session/new'
    })!
    const acpParams = (newCall.payload as { params: { params: Record<string, unknown> } }).params.params
    expect(acpParams.cwd).toBe('crane:cwd:from-host')
  })

  it('refuses to replay a step the Host already executed', async () => {
    const { transport } = setup({ host: { accepted: false, duplicate: true } })
    await expect(transport.dispatch(step, 'run-1:node-1')).rejects.toMatchObject({ code: 'DUPLICATE_STEP' })
  })

  it('cancels the session when the prompt is rejected', async () => {
    const { channel, transport } = setup({ host: { accepted: false, stopReason: 'refusal' } })
    await expect(transport.dispatch(step, 'run-1:node-1')).rejects.toMatchObject({ code: 'PROMPT_REJECTED' })
    expect(channel.methodCalled('session/cancel')).toBe(true)
  })

  it('surfaces prompt_failed with the host code', async () => {
    const { transport } = setup({ host: { failPrompt: 'AGENT_BUSY' } })
    await expect(transport.dispatch(step, 'run-1:node-1')).rejects.toMatchObject({ code: 'AGENT_BUSY' })
  })

  it('fails when the agent returns no assistant text', async () => {
    const { transport } = setup({ host: { chunks: [] } })
    await expect(transport.dispatch(step, 'run-1:node-1')).rejects.toBeInstanceOf(AcpError)
  })

  it('uses the per-step device override for the target host', async () => {
    const resolveHostIdentityKey = vi.fn(async () => 'host-key')
    const { transport } = setup({ host: { chunks: ['ok'] }, overrides: { resolveHostIdentityKey } })

    await expect(transport.dispatch({ ...step, deviceId: 'host-2' }, 'run-1:node-1')).resolves.toMatchObject({ result: 'ok' })
    expect(resolveHostIdentityKey).toHaveBeenCalledWith('host-2')
  })
})
