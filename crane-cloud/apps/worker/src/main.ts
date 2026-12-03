import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import { createCraneWorkflows, type RemoteStepTransport } from './workflow.js'
import { CraneRemoteStepTransport, generateKeyPair } from '@crane/cloud-remote-client'

/**
 * 从环境变量构造生产传输层。
 *
 * Worker 以受限 Remote Client 的身份连桌面 Host：它有自己的设备身份，
 * 不能复用 API 的账号 token —— 设备 token 才能走 hello 鉴权。
 */
function buildTransport(): RemoteStepTransport {
  const required = [
    'CRANE_RELAY_URL',
    'CRANE_WORKER_DEVICE_ID',
    'CRANE_WORKER_ACCESS_TOKEN',
    'CRANE_WORKER_PRIVATE_KEY',
    'CRANE_WORKER_PUBLIC_KEY',
    'CRANE_DEFAULT_HOST_DEVICE_ID',
    'CRANE_API_BASE_URL',
  ] as const
  const missing = required.filter(key => !process.env[key])
  if (missing.length) throw new Error(`Worker transport is missing: ${missing.join(', ')}`)

  const apiBase = process.env.CRANE_API_BASE_URL!
  const accountToken = process.env.CRANE_API_TOKEN

  // Host 的 identityKey 与默认工作区都要向 API 查询；缓存一次即可。
  const identityCache = new Map<string, string>()
  const workspaceCache = new Map<string, string | undefined>()

  return new CraneRemoteStepTransport({
    relayUrl: process.env.CRANE_RELAY_URL!,
    accessToken: process.env.CRANE_WORKER_ACCESS_TOKEN!,
    deviceId: process.env.CRANE_WORKER_DEVICE_ID!,
    privateKey: process.env.CRANE_WORKER_PRIVATE_KEY!,
    publicKey: process.env.CRANE_WORKER_PUBLIC_KEY!,
    defaultHostDeviceId: process.env.CRANE_DEFAULT_HOST_DEVICE_ID!,
    clientVersion: 'crane-cloud-worker/0.1.0',
    ...(process.env.CRANE_STEP_TIMEOUT_MS ? { stepTimeoutMs: Number(process.env.CRANE_STEP_TIMEOUT_MS) } : {}),
    async resolveHostIdentityKey(hostDeviceId: string) {
      const cached = identityCache.get(hostDeviceId)
      if (cached) return cached
      if (!accountToken) throw new Error('CRANE_API_TOKEN is required to resolve a host identity key.')
      const response = await fetch(`${apiBase}/api/v1/devices/${encodeURIComponent(hostDeviceId)}`, {
        headers: { authorization: `Bearer ${accountToken}` },
      })
      if (!response.ok) throw new Error(`host lookup failed: ${response.status}`)
      const body = await response.json() as { device?: { identityKey?: unknown } }
      const key = body.device?.identityKey
      if (typeof key !== 'string') throw new Error('host lookup returned no identityKey')
      identityCache.set(hostDeviceId, key)
      return key
    },
    async resolveWorkspaceId(hostDeviceId: string) {
      if (workspaceCache.has(hostDeviceId)) return workspaceCache.get(hostDeviceId)
      // 工作区列表需要走 ACP；拿不到就让 Host 用默认工作区。
      workspaceCache.set(hostDeviceId, undefined)
      return undefined
    },
  })
}

export async function startWorker(transport: RemoteStepTransport): Promise<void> {
  if (!process.env.HATCHET_CLIENT_TOKEN) throw new Error('HATCHET_CLIENT_TOKEN is required')
  const { hatchet, workflow, agentStep } = createCraneWorkflows(transport)
  const worker = await hatchet.worker('crane-cloud-worker', { workflows: [workflow, agentStep], slots: 20 })
  await worker.start()
}

if (process.argv[1]?.endsWith('main.ts') || process.argv[1]?.endsWith('main.js')) {
  // 直接运行时才装配生产传输层；被测试 import 时不触发。
  startWorker(buildTransport()).catch(error => {
    console.error(error instanceof Error ? `${error.name}: ${error.message}` : error)
    process.exitCode = 1
  })
}

export { buildTransport }
