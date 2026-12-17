import type { FastifyInstance, FastifyRequest } from 'fastify'
import { deviceRegistrationRequestSchema, deviceRefreshRequestSchema } from '@dsh-remote/protocol'
import { z } from 'zod'
import { ApiError } from './errors.js'
import { accountIdFromHeaders, type Auth } from './auth.js'
import type { RemoteStore } from './store/types.js'
import type { RemoteGateway } from './gateway.js'

type Dependencies = {
  auth: Auth
  store: RemoteStore
  gateway: RemoteGateway
  config: { publicUrl: string; trustedOrigins: string[]; loginLockout?: boolean }
  pgProbe?: () => Promise<void>
  /** 用于停用账号校验；未提供时跳过（仅测试替身会省略）。 */
  isSuspended?: (accountId: string) => Promise<boolean>
  /** 设备 token 路径的账号状态校验；未提供时跳过。 */
  assertAccountActive?: (accountId: string) => Promise<void>
}

const rateLimits = new Map<string, { count: number; until: number }>()
const authFailures = new Map<string, { count: number; until: number }>()

function clientKey(request: FastifyRequest): string {
  // P0 does not trust arbitrary forwarding headers. A production proxy must be
  // configured explicitly before request.ip can reflect a trusted client chain.
  return request.ip
}

/** 计数表硬上限：防止海量不同 IP 把内存撑爆。 */
const MAX_RATE_ENTRIES = 4096
const MAX_AUTH_FAILURE_ENTRIES = 4096

function rateLimit(key: string, maximum: number): void {
  const now = Date.now()
  // 表会随不同 IP 无限增长。超过上限时先清过期项，
  // 若仍然超限（说明都是活跃的新 IP），按插入顺序淘汰最旧的。
  if (rateLimits.size >= MAX_RATE_ENTRIES) {
    for (const [entryKey, entry] of rateLimits) if (entry.until <= now) rateLimits.delete(entryKey)
    if (rateLimits.size >= MAX_RATE_ENTRIES) {
      for (const entryKey of rateLimits.keys()) {
        rateLimits.delete(entryKey)
        if (rateLimits.size < MAX_RATE_ENTRIES) break
      }
    }
  }
  const entry = rateLimits.get(key) ?? { count: 0, until: now + 60_000 }
  if (entry.until <= now) { entry.count = 0; entry.until = now + 60_000 }
  entry.count += 1
  rateLimits.set(key, entry)
  if (entry.count > maximum) throw new ApiError('RATE_LIMITED', 429, true)
}

/**
 * 登录失败计数：同一 IP 10 次、同一账号 5 次后锁定 15 分钟。
 * 只统计失败，成功即清零，避免正常用户被误锁。
 *
 * `enabled` 为 false 时整体跳过（联调期用），通用限流仍然生效。
 */
function assertLoginAllowed(ip: string, email: string | undefined, enabled: boolean): void {
  if (!enabled) return
  const now = Date.now()
  for (const key of [`ip:${ip}`, ...(email ? [`email:${email.toLowerCase()}`] : [])]) {
    const entry = authFailures.get(key)
    if (entry && entry.until > now && entry.count >= (key.startsWith('ip:') ? 10 : 5)) {
      throw new ApiError('LOGIN_LOCKED', 429, true)
    }
  }
}

function recordLoginFailure(ip: string, email: string | undefined, enabled: boolean): void {
  if (!enabled) return
  // 只在写入时清理，避免每次登录都全表遍历。
  if (authFailures.size >= MAX_AUTH_FAILURE_ENTRIES) {
    const now = Date.now()
    for (const [key, entry] of authFailures) if (entry.until <= now) authFailures.delete(key)
  }
  const until = Date.now() + 15 * 60_000
  for (const key of [`ip:${ip}`, ...(email ? [`email:${email.toLowerCase()}`] : [])]) {
    const entry = authFailures.get(key) ?? { count: 0, until }
    entry.count += 1
    entry.until = until
    authFailures.set(key, entry)
  }
}

function clearLoginFailures(ip: string, email: string | undefined): void {
  authFailures.delete(`ip:${ip}`)
  if (email) authFailures.delete(`email:${email.toLowerCase()}`)
}

function authBearer(request: FastifyRequest): string | undefined {
  const value = request.headers.authorization
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7) : undefined
}

/** 登录请求里的邮箱只用于失败计数，不落日志。 */
function readEmail(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const email = (body as { email?: unknown }).email
  return typeof email === 'string' && email.length <= 254 ? email : undefined
}

export function registerRoutes(app: FastifyInstance, deps: Dependencies): void {
  const { auth, store, gateway, config } = deps
  // 未显式配置时保持开启：安全默认值。
  const lockoutEnabled = config.loginLockout !== false

  app.addHook('onRequest', async (request, reply) => {
    if (request.url === '/health') return
    if (request.method === 'OPTIONS') return
    rateLimit(clientKey(request), 240)
    const allowedOrigins = config.trustedOrigins.length ? config.trustedOrigins : [config.publicUrl]
    if (typeof request.headers.origin === 'string' && !allowedOrigins.includes(request.headers.origin)) {
      throw new ApiError('AUTH_INVALID', 403)
    }
    reply.header('Cache-Control', 'no-store')
    reply.header('X-Content-Type-Options', 'nosniff')
  })

  app.get('/health', async () => {
    await deps.pgProbe?.()
    return { status: 'ok', service: 'crane-cloud', remote: 'v1' }
  })

  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    async handler(request, reply) {
      rateLimit(`auth:${clientKey(request)}`, request.method === 'POST' ? 20 : 240)
      const isAuthPost = request.method === 'POST' && /\/api\/auth\/sign-(in|up)\//.test(request.url)
      // 登录失败锁定只统计 sign-in：注册失败（比如邮箱已存在）不该把登录也锁住。
      const isSignIn = request.method === 'POST' && /\/api\/auth\/sign-in\//.test(request.url)
      const email = isAuthPost ? readEmail(request.body) : undefined
      if (isSignIn) assertLoginAllowed(clientKey(request), email, lockoutEnabled)
      const url = new URL(request.url, config.publicUrl)
      const headers = fromNodeHeadersCompat(request)
      const init: RequestInit = { method: request.method, headers }
      if (request.body !== undefined) init.body = Buffer.isBuffer(request.body) ? new Uint8Array(request.body) : JSON.stringify(request.body)
      const response = await auth.handler(new Request(url, init))
      if (isSignIn && !response.ok) recordLoginFailure(clientKey(request), email, lockoutEnabled)
      if (isAuthPost && response.ok) clearLoginFailures(clientKey(request), email)
      // Better Auth 不认识我们的 status 列，停用账号必须在签发会话这一步拦住。
      if (response.ok && isAuthPost) {
        const payload = await response.clone().json().catch(() => undefined) as { user?: { id?: string } } | undefined
        const userId = payload?.user?.id
        if (userId && deps.isSuspended && await deps.isSuspended(userId)) {
          return reply.code(403).send({
            error: { code: 'ACCOUNT_SUSPENDED', message: 'ACCOUNT_SUSPENDED', retryable: false },
          })
        }
      }
      reply.code(response.status)
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() !== 'set-cookie') reply.header(key, value)
      })
      const cookies = response.headers.getSetCookie()
      if (cookies.length) reply.header('set-cookie', cookies)
      return reply.send(response.body ? await response.text() : null)
    },
  })

  app.get('/api/v1/auth/me', async request => {
    const session = await auth.api.getSession({ headers: fromNodeHeadersCompat(request) })
    if (!session?.user.id) throw new ApiError('ACCOUNT_AUTH_REQUIRED', 401)
    return { account: session.user.email || session.user.id }
  })
  app.get('/api/v1/auth/oauth/status', async () => ({ configured: false }))
  app.get('/api/v1/auth/oauth/github/status', async () => ({ configured: false }))
  app.get('/api/v1/auth/oauth/providers', async () => ({ items: [] }))

  app.get('/api/v1/devices/self/membership', async request => {
    await store.authenticate(authBearer(request) ?? '')
    return { status: 'none', expiresAt: null }
  })

  app.post('/api/v1/devices/register', async request => {
    const accountId = await accountIdFromHeaders(auth, request.headers)
    await deps.assertAccountActive?.(accountId)
    const { device } = deviceRegistrationRequestSchema.parse(request.body)
    return store.register(accountId, device)
  })

  app.post('/api/v1/auth/refresh', async request => {
    const { deviceId, refreshToken } = deviceRefreshRequestSchema.parse(request.body)
    return store.refresh(deviceId, refreshToken)
  })

  app.get('/api/v1/account/devices', async request => {
    const accountId = await accountIdFromHeaders(auth, request.headers)
    await deps.assertAccountActive?.(accountId)
    const hosts = await store.listHosts(accountId)
    return {
      items: hosts.map(device => ({
        deviceId: device.descriptor.deviceId,
        name: device.descriptor.name,
        platform: device.descriptor.platform,
        clientVersion: device.descriptor.clientVersion,
        online: gateway.isOnline(device.descriptor.deviceId),
        lastSeenAt: device.lastSeenAt,
      })),
    }
  })

  app.get('/api/v1/devices', async request => {
    const source = await store.authenticate(authBearer(request) ?? '')
    await deps.assertAccountActive?.(source.ownerAccount)
    if (source.descriptor.role !== 'client') throw new ApiError('MEMBERSHIP_REQUIRED', 403)
    const hosts = await store.listHosts(source.ownerAccount, source.descriptor.deviceId)
    return {
      nextCursor: null,
      items: hosts.map(device => {
        const { identityKey: _identityKey, ...publicDescriptor } = device.descriptor
        return {
          ...publicDescriptor,
          membershipId: device.membershipId,
          lastSeenAt: device.lastSeenAt,
          online: gateway.isOnline(device.descriptor.deviceId),
        }
      }),
    }
  })

  app.get('/api/v1/devices/:deviceId/presence', async request => {
    const source = await store.authenticate(authBearer(request) ?? '')
    await deps.assertAccountActive?.(source.ownerAccount)
    const { deviceId } = z.object({ deviceId: z.uuid() }).parse(request.params)
    const target = await store.getAuthorized(source.descriptor.deviceId, deviceId)
    return {
      deviceId,
      online: gateway.isOnline(deviceId),
      lastSeenAt: target.lastSeenAt,
    }
  })

  app.get('/api/v1/devices/:deviceId', async request => {
    const source = await store.authenticate(authBearer(request) ?? '')
    await deps.assertAccountActive?.(source.ownerAccount)
    const { deviceId } = z.object({ deviceId: z.uuid() }).parse(request.params)
    const target = await store.getAuthorized(source.descriptor.deviceId, deviceId)
    return {
      ...target.descriptor,
      membershipId: target.membershipId,
      revoked: undefined,
      ownerAccount: undefined,
      lastSeenAt: target.lastSeenAt,
      online: gateway.isOnline(deviceId),
    }
  })

  app.delete('/api/v1/account/devices/:deviceId', async (request, reply) => {
    const accountId = await accountIdFromHeaders(auth, request.headers)
    await deps.assertAccountActive?.(accountId)
    const { deviceId } = z.object({ deviceId: z.uuid() }).parse(request.params)
    await store.revokeAccount(accountId, deviceId)
    return reply.code(200).send({ status: 'revoked' })
  })

  app.delete('/api/v1/devices/self', async request => {
    const source = await store.authenticate(authBearer(request) ?? '')
    await store.revokeSelf(source.descriptor.deviceId)
    return { status: 'revoked' }
  })
}

function fromNodeHeadersCompat(request: FastifyRequest): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(key, item)
    else if (value !== undefined) headers.append(key, String(value))
  }
  return headers
}
