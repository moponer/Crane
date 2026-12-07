/**
 * 把 Hatchet 的 Agent 步骤接到桌面 Host 的 ACP 会话上。
 *
 * 每次 dispatch 都新建一个 ACP 会话：工作流步骤之间不应共享对话上下文，
 * 否则前一步的输出会污染后一步的提示。产物只取最终 assistant 文本。
 */
import { AcpClient, AcpError, type AcpEvent } from './acp.js'
import { RelayChannel, type RelayClientOptions } from './relay.js'

export interface StepDispatchInput {
  runId: string
  workflowId: string
  revision: number
  nodeId: string
  prompt: string
  /** 目标 Host；缺省时使用 transport 配置里的默认 Host。 */
  deviceId?: string
  /** ACP 工作目录（`crane:cwd:` 不透明 id）；缺省用 Host 的默认工作区。 */
  workspaceId?: string
}

export interface StepDispatchOutput {
  status: 'success'
  result: string
}

export interface TransportOptions {
  /** 协调器 WebSocket 地址。 */
  relayUrl: string
  /** 云端 Worker 自己的设备 token（由 /api/v1/devices/register 取得）。 */
  accessToken: string
  deviceId: string
  privateKey: string
  publicKey: string
  /** 默认目标 Host。 */
  defaultHostDeviceId: string
  /** 取得 Host 的 identityKey（通常是 /api/v1/devices/:id）。 */
  resolveHostIdentityKey: (hostDeviceId: string) => Promise<string>
  /** 取得 Host 的默认工作区 id（通常是 dsh/workspaceList 的第一项）。 */
  resolveWorkspaceId?: (hostDeviceId: string) => Promise<string | undefined>
  clientVersion?: string
  /** 单步超时，默认 10 分钟。 */
  stepTimeoutMs?: number
}

const DEFAULT_STEP_TIMEOUT_MS = 10 * 60_000

/**
 * `RemoteStepTransport` 的生产实现。
 *
 * 与 worker 包里的接口同名同形，但不 import 它，避免包之间循环依赖。
 */
export class CraneRemoteStepTransport {
  constructor(private readonly options: TransportOptions) {}

  async dispatch(input: StepDispatchInput, idempotencyKey: string): Promise<StepDispatchOutput> {
    const hostDeviceId = input.deviceId ?? this.options.defaultHostDeviceId
    const identityKey = await this.options.resolveHostIdentityKey(hostDeviceId)

    const channel = await RelayChannel.connect({
      ...this.relayOptions(hostDeviceId, identityKey),
    })
    const client = new AcpClient(channel)
    const timeoutMs = this.options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS

    try {
      // 桌面端 `session/new` 的 `cwd` 是必填的（缺省会抛 ACP_WORKSPACE_UNAVAILABLE）。
      // 调用方没给就主动问 Host 要第一个工作区，不要直接传 undefined。
      const workspaceId = input.workspaceId
        ?? await this.options.resolveWorkspaceId?.(hostDeviceId)
        ?? await this.firstWorkspaceId(client, timeoutMs)
      if (!workspaceId) {
        throw new AcpError('WORKSPACE_UNAVAILABLE', 'The host exposes no workspace to run the step in.')
      }
      const created = await client.call('session/new', {
        backend: 'crane',
        cwd: workspaceId,
      }, { timeoutMs }) as { sessionId?: unknown }
      const sessionId = typeof created?.sessionId === 'string' ? created.sessionId : undefined
      if (!sessionId) throw new AcpError('INVALID_MESSAGE', 'session/new did not return a session id.')

      const text = await this.runPrompt(client, sessionId, input.prompt, idempotencyKey, timeoutMs, workspaceId)
      return { status: 'success', result: text }
    } finally {
      client.close()
    }
  }

  /**
   * 从 Host 的工作区列表里取第一个可用的 id。
   *
   * 桌面端 `dsh/workspaceList` 直接返回**裸数组**
   * （见 apps/desktop/src/remote-host/acp/host.ts 的 workspaceList），
   * 不是 `{ workspaces: [...] }`。两种形状都兼容，避免再次因为外层包装而取不到值。
   */
  private async firstWorkspaceId(client: AcpClient, timeoutMs: number): Promise<string | undefined> {
    try {
      const listed = await client.call('dsh/workspaceList', { backend: 'crane' }, { timeoutMs })
      const items = Array.isArray(listed)
        ? listed
        : (listed as { workspaces?: unknown } | undefined)?.workspaces
      if (!Array.isArray(items)) return undefined
      for (const item of items) {
        const entry = item as { workspaceId?: unknown; path?: unknown }
        const id = entry?.workspaceId ?? entry?.path
        if (typeof id === 'string' && id.length > 0) return id
      }
      return undefined
    } catch {
      return undefined
    }
  }

  private relayOptions(hostDeviceId: string, hostIdentityKey: string): RelayClientOptions {
    return {
      url: this.options.relayUrl,
      accessToken: this.options.accessToken,
      deviceId: this.options.deviceId,
      privateKey: this.options.privateKey,
      publicKey: this.options.publicKey,
      hostDeviceId,
      hostIdentityKey,
      ...(this.options.clientVersion ? { clientVersion: this.options.clientVersion } : {}),
    }
  }

  /**
   * 发送 prompt 并收集流式输出，直到 `prompt_completed`。
   *
   * `_meta.clientRequestId` 用幂等键：Host 对同一键不会重复执行，
   * 返回 `duplicate: true` 时直接失败而不是重放。
   */
  private async runPrompt(
    client: AcpClient,
    sessionId: string,
    prompt: string,
    idempotencyKey: string,
    timeoutMs: number,
    workspaceId: string | undefined,
  ): Promise<string> {
    const streamId = `session:${sessionId.replace(/^crane:/, '')}`
    const chunks: string[] = []
    let finished = false
    let failure: Error | undefined

    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new AcpError('STEP_TIMEOUT', 'ACP prompt did not finish in time.'))
      }, timeoutMs)
      timer.unref?.()

      const off = client.onEvent((event: AcpEvent) => {
        if (event.kind === 'stream.closed') {
          if (!finished) {
            finished = true
            clearTimeout(timer)
            off()
            reject(new AcpError('STREAM_CLOSED', 'The ACP stream closed before the turn finished.'))
          }
          return
        }
        if (event.streamId !== streamId) return
        if (event.method === 'session/update') {
          // 注意嵌套层级：sessionUpdate 在 `params.update.sessionUpdate`，
          // 不是 `params.sessionUpdate`。读错会永远收不到文本和终止信号。
          const params = event.params as { update?: unknown } | undefined
          const update = params?.update as
            | { sessionUpdate?: unknown; content?: unknown; code?: unknown }
            | undefined
          if (update?.sessionUpdate === 'agent_message_chunk') {
            const text = extractText(update.content)
            if (text) chunks.push(text)
          }
          // 桌面端 `PROMPT_TERMINAL_UPDATES` 只有这两个值，
          // 见 apps/desktop/src/remote-host/acp/host.ts。
          if (update?.sessionUpdate === 'prompt_failed') {
            finished = true
            clearTimeout(timer)
            off()
            reject(new AcpError(
              typeof update.code === 'string' ? update.code : 'PROMPT_FAILED',
              'The agent reported a failed turn.',
            ))
            return
          }
          if (update?.sessionUpdate === 'prompt_completed') {
            finished = true
            clearTimeout(timer)
            off()
            resolve()
          }
          return
        }
        if (event.method === 'prompt_completed') {
          finished = true
          clearTimeout(timer)
          off()
          resolve()
        }
      })
    })

    // 先订阅再发送，避免漏掉第一批流式帧。
    const accepted = await client.call('session/prompt', {
      backend: 'crane',
      sessionId,
      prompt: [{ type: 'text', text: prompt }],
      ...(workspaceId ? { workspacePath: workspaceId } : {}),
      _meta: { clientRequestId: idempotencyKey },
    }, { timeoutMs }) as { accepted?: unknown; duplicate?: unknown; stopReason?: unknown } | undefined

    // 所有失败路径都必须取消会话，否则 Host 侧会一直占着这个会话。
    try {
      if (accepted?.duplicate === true) {
        throw new AcpError('DUPLICATE_STEP', 'This step was already executed; refusing to replay.')
      }
      if (accepted?.accepted !== true) {
        throw new AcpError('PROMPT_REJECTED', `The Host rejected the prompt (${String(accepted?.stopReason ?? 'unknown')}).`)
      }
      await done
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error))
      this.cancelQuietly(client, sessionId)
      throw failure
    }

    const text = chunks.join('').trim()
    if (!text) {
      this.cancelQuietly(client, sessionId)
      throw new AcpError('EMPTY_RESULT', 'The agent produced no assistant text.')
    }
    return text
  }

  /**
   * 尽力取消，但不阻塞失败路径。
   *
   * `client.call` 的 send 是同步的，所以帧已经发出去了；这里不等响应，
   * 否则 Host 不回应取消时会把一个已经失败的步骤再拖满整个超时。
   */
  private cancelQuietly(client: AcpClient, sessionId: string): void {
    void client.call('session/cancel', { backend: 'crane', sessionId }, { timeoutMs: 2_000 }).catch(() => undefined)
  }
}

/** ACP content block → 纯文本。只取文本块，忽略图片与工具调用。 */
function extractText(content: unknown): string | undefined {
  if (typeof content === 'string') return content
  if (typeof content !== 'object' || content === null) return undefined
  const block = content as { type?: unknown; text?: unknown }
  if (block.type === 'text' && typeof block.text === 'string') return block.text
  return undefined
}
