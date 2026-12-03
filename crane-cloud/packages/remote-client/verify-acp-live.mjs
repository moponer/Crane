/**
 * 真实 ACP 联调：连真实桌面 Host，跑一次 session/new + session/prompt。
 *
 * 这是验证云端 Worker 传输层是否正确的唯一硬证据。
 * 不依赖 Hatchet —— 直接调用 CraneRemoteStepTransport。
 *
 *   node verify-acp-live.mjs <email> <password> [hostDeviceId]
 */
import { randomUUID } from 'node:crypto'
import { CraneRemoteStepTransport } from './dist/stepTransport.js'
import { generateKeyPair } from './dist/crypto.js'

const BASE = 'https://hermix.cssso.com'
const WS_URL = 'wss://hermix.cssso.com/ws/v1/connect'
const origin = BASE

const email = process.argv[2]
const password = process.argv[3]
const explicitHost = process.argv[4]

async function signIn() {
  const r = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ email, password }),
  })
  if (!r.ok) throw new Error(`sign-in ${r.status}`)
  return (await r.json()).token
}

async function registerWorker(accountToken, keys) {
  const deviceId = randomUUID()
  const r = await fetch(`${BASE}/api/v1/devices/register`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accountToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      v: 1,
      device: { deviceId, name: 'acp-verify', role: 'client', platform: 'node', identityKey: keys.publicKey, clientVersion: 'verify/0.1.0' },
    }),
  })
  if (!r.ok) throw new Error(`register ${r.status} ${await r.text()}`)
  return { deviceId, accessToken: (await r.json()).accessToken }
}

async function listHosts(accountToken) {
  const r = await fetch(`${BASE}/api/v1/account/devices`, { headers: { authorization: `Bearer ${accountToken}` } })
  if (!r.ok) throw new Error(`devices ${r.status}`)
  return (await r.json()).items
}

async function hostDescriptor(workerToken, hostDeviceId) {
  const r = await fetch(`${BASE}/api/v1/devices/${encodeURIComponent(hostDeviceId)}`, {
    headers: { authorization: `Bearer ${workerToken}` },
  })
  if (!r.ok) throw new Error(`descriptor ${r.status}`)
  return r.json()
}

async function main() {
  const accountToken = await signIn()
  console.log('sign-in: OK')

  const hosts = await listHosts(accountToken)
  const online = hosts.filter(h => h.online)
  console.log('hosts:', hosts.map(h => `${h.name}(${h.deviceId.slice(0, 8)}) online=${h.online}`).join(', '))
  if (online.length === 0) throw new Error('没有在线的桌面 Host，无法联调')

  const host = explicitHost ?? online[0].deviceId
  const keys = generateKeyPair()
  const worker = await registerWorker(accountToken, keys)
  console.log('worker device registered:', worker.deviceId.slice(0, 8))

  const descriptor = await hostDescriptor(worker.accessToken, host)
  if (typeof descriptor.identityKey !== 'string') throw new Error('Host 未返回 identityKey')
  console.log('host identityKey:', descriptor.identityKey.slice(0, 12) + '...')

  const transport = new CraneRemoteStepTransport({
    relayUrl: WS_URL,
    accessToken: worker.accessToken,
    deviceId: worker.deviceId,
    privateKey: keys.privateKey,
    publicKey: keys.publicKey,
    defaultHostDeviceId: host,
    clientVersion: 'crane-cloud-worker/0.1.0',
    stepTimeoutMs: 180_000,
    async resolveHostIdentityKey() { return descriptor.identityKey },
    async resolveWorkspaceId() { return undefined },
  })

  console.log('dispatching session/prompt ...')
  const started = Date.now()
  const result = await transport.dispatch({
    runId: 'verify-run',
    workflowId: 'verify-workflow',
    revision: 1,
    nodeId: 'verify-node',
    prompt: '用一句话回答：1+1 等于几？',
  }, `verify-${Date.now()}`)

  const elapsed = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`RESULT: ${result.status} in ${elapsed}s`)
  console.log('agent text:', JSON.stringify(result.result.slice(0, 400)))

  // 清理探测设备。
  await fetch(`${BASE}/api/v1/devices/self`, {
    method: 'DELETE', headers: { authorization: `Bearer ${worker.accessToken}` },
  }).catch(() => undefined)
  console.log('worker device revoked')
}

main().catch(error => {
  console.error('RESULT: FAILED')
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error)
  process.exitCode = 1
})
