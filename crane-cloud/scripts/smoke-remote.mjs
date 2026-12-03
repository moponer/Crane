import { randomBytes, randomUUID } from 'node:crypto'
import WebSocket from 'ws'

const base = (process.env.SMOKE_BASE_URL ?? 'https://hermix.cssso.com').replace(/\/$/, '')
const email = process.env.SMOKE_EMAIL ?? 'smoke-p0@crane.local'
const password = process.env.SMOKE_PASSWORD
if (!password || password.length < 12) throw new Error('SMOKE_PASSWORD with at least 12 characters is required')

async function api(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      origin: base,
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) throw new Error(`${method} ${path} failed with HTTP ${response.status}: ${await response.text()}`)
  return response.json()
}

function device(role, byte) {
  return {
    deviceId: randomUUID(), name: `smoke-${role}`, role, platform: role === 'host' ? 'windows' : 'android',
    identityKey: randomBytes(32).toString('base64url'), clientVersion: '0.1.0',
  }
}

function frame(type, payload) {
  return { v: 1, id: randomUUID(), type, timestamp: Date.now(), payload }
}

class Socket {
  constructor(device, token) {
    this.device = device
    this.queue = []
    this.waiters = []
    this.closed = new Promise(resolve => {
      this.ws = new WebSocket(`${base.replace('https:', 'wss:').replace('http:', 'ws:')}/ws/v1/connect`)
      this.ws.on('message', data => {
        const value = JSON.parse(data.toString())
        this.queue.push(value)
        this.waiters.shift()?.()
      })
      this.ws.once('close', resolve)
      this.ws.once('open', () => this.send('hello', {
        role: device.role, deviceId: device.deviceId, accessToken: token,
        protocols: [1], capabilities: ['transport.relay'], clientVersion: '0.1.0',
      }))
    })
  }
  send(type, payload) { this.ws.send(JSON.stringify(frame(type, payload))) }
  async next(type) {
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      const index = this.queue.findIndex(item => item.type === type)
      if (index >= 0) return this.queue.splice(index, 1)[0]
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 10000)
        this.waiters.push(() => { clearTimeout(timer); resolve() })
      })
    }
    throw new Error(`timeout waiting for ${type}`)
  }
}

const signup = await api('/api/auth/sign-up/email', { method: 'POST', body: { email, name: 'P0 Smoke', password } })
const accountToken = signup.token ?? signup.session?.token
if (!accountToken) throw new Error('sign-up did not issue a bearer token')
const hostDevice = device('host', 1), clientDevice = device('client', 2)
const hostTokens = await api('/api/v1/devices/register', { method: 'POST', token: accountToken, body: { v: 1, device: hostDevice } })
const clientTokens = await api('/api/v1/devices/register', { method: 'POST', token: accountToken, body: { v: 1, device: clientDevice } })
const discovered = await api('/api/v1/devices', { token: clientTokens.accessToken })
if (!discovered.items.some(item => item.deviceId === hostDevice.deviceId)) throw new Error('Host was not discovered')
if (discovered.items.some(item => item.identityKey)) throw new Error('Host list leaked identityKey')
console.log('account, registration and discovery: ok')

const host = new Socket(hostDevice, hostTokens.accessToken)
await host.next('hello.ack')
const client = new Socket(clientDevice, clientTokens.accessToken)
await client.next('hello.ack')
client.send('connect.request', { hostDeviceId: hostDevice.deviceId, preferredTransports: ['relay'] })
const incoming = await host.next('connect.incoming')
const connectionId = incoming.payload.connectionId
host.send('connect.accepted', { connectionId })
await client.next('connect.accepted')
client.send('transport.selected', { connectionId, targetDeviceId: hostDevice.deviceId, transport: 'relay' })
await host.next('transport.selected')
client.send('secure.handshake', { connectionId, targetDeviceId: hostDevice.deviceId, step: 1, data: randomBytes(32).toString('base64url') })
await host.next('secure.handshake')
host.send('secure.handshake', { connectionId, targetDeviceId: clientDevice.deviceId, step: 2, data: randomBytes(32).toString('base64url') })
await client.next('secure.handshake')
const ciphertext = randomBytes(48).toString('base64url')
client.send('relay', { connectionId, targetDeviceId: hostDevice.deviceId, counter: 0, ciphertext })
const relayed = await host.next('relay')
if (relayed.payload.ciphertext !== ciphertext) throw new Error('Relay ciphertext changed')
console.log('hello, connect, Noise envelope and Relay: ok')

await api(`/api/v1/account/devices/${hostDevice.deviceId}`, { method: 'DELETE', token: accountToken })
const revoked = await Promise.race([host.closed, new Promise((_, reject) => setTimeout(() => reject(new Error('revoke close timeout')), 5000))])
if (revoked !== 4004) throw new Error(`unexpected revoke close code ${revoked}`)
client.ws.close()
console.log('device revocation: ok')
console.log('P0 public smoke passed; remove the smoke account from the database.')
