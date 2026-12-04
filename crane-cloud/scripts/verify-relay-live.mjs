/**
 * 连生产协调器验证 Relay 传输。
 *
 * 用真实账号注册一个 client 设备，向真实的 `/ws/v1/connect` 发起
 * hello → connect.request，确认云端接受并回 hello.ack。
 *
 * 不要求 Host 在线：connect.request 对不在线 Host 会被拒绝，
 * 这里只验证"hello + 协议版本 + 鉴权"这一段是通的。
 *
 *   CRANE_EMAIL=... CRANE_PASSWORD=... node scripts/verify-relay-live.mjs
 *   node scripts/verify-relay-live.mjs <email> <password>   # 兼容旧用法
 *
 * 优先读环境变量：密码走命令行会留在 shell 历史与进程列表里。
 */
import { WebSocket } from 'ws'
import {
  createControlFrame,
  decodeControlFrame,
  encodeControlFrame,
} from '@dsh-remote/protocol'
import { generateKeyPair } from '../packages/remote-client/dist/crypto.js'

const BASE = 'https://hermix.cssso.com'
const WS_URL = 'wss://hermix.cssso.com/ws/v1/connect'

const email = process.env.CRANE_EMAIL ?? process.argv[2]
const password = process.env.CRANE_PASSWORD ?? process.argv[3]
if (!email || !password) {
  console.error('usage: CRANE_EMAIL=... CRANE_PASSWORD=... node verify-relay-live.mjs')
  process.exit(1)
}

const origin = BASE

async function signIn() {
  const response = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ email, password }),
  })
  if (!response.ok) throw new Error(`sign-in failed: ${response.status}`)
  const body = await response.json()
  return body.token
}

async function registerClient(accountToken, keys) {
  const response = await fetch(`${BASE}/api/v1/devices/register`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accountToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      v: 1,
      device: {
        deviceId: crypto.randomUUID(),
        name: 'relay-verify',
        role: 'client',
        platform: 'node',
        identityKey: keys.publicKey,
        clientVersion: 'verify/0.1.0',
      },
    }),
  })
  if (!response.ok) throw new Error(`register failed: ${response.status} ${await response.text()}`)
  return response.json()
}

/** 发 hello，等到 hello.ack；返回 ack payload。 */
function hello(accessToken, deviceId) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL, { headers: { origin } })
    const timer = setTimeout(() => {
      ws.terminate()
      reject(new Error('timeout waiting for hello.ack'))
    }, 15_000)

    ws.on('open', () => {
      ws.send(encodeControlFrame(createControlFrame('hello', {
        role: 'client',
        deviceId,
        accessToken,
        protocols: [1],
        capabilities: ['transport.relay'],
        clientVersion: 'verify/0.1.0',
      })))
    })
    ws.on('message', raw => {
      const frame = decodeControlFrame(String(raw))
      if (frame.type === 'hello.ack') {
        clearTimeout(timer)
        ws.close(1000, 'done')
        resolve(frame.payload)
      }
      if (frame.type === 'error') {
        clearTimeout(timer)
        ws.close()
        reject(new Error(`coordinator error: ${JSON.stringify(frame.payload)}`))
      }
    })
    ws.on('error', error => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

async function main() {
  const keys = generateKeyPair()
  const accountToken = await signIn()
  console.log('sign-in: OK')

  const device = await registerClient(accountToken, keys)
  console.log('device registered: OK')

  const ack = await hello(device.accessToken, device.deviceId)
  console.log('hello.ack:', JSON.stringify({
    protocol: ack.protocol,
    serverVersion: ack.serverVersion,
    maxRelayFrameBytes: ack.maxRelayFrameBytes,
  }))

  if (ack.protocol !== 1) throw new Error(`unexpected protocol ${ack.protocol}`)
  if (ack.maxRelayFrameBytes !== 1024 * 1024) throw new Error(`unexpected relay frame limit ${ack.maxRelayFrameBytes}`)

  // 清理：撤销本次注册的探测设备。
  const revoke = await fetch(`${BASE}/api/v1/devices/self`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${device.accessToken}` },
  })
  console.log('device revoked:', revoke.status)
  console.log('RESULT: OK')
}

main().catch(error => {
  console.error('RESULT: FAILED')
  console.error(error)
  process.exitCode = 1
})
