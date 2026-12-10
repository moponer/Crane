import { randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import type { AppConfig } from '../config.js'
import { ApiError } from '../errors.js'
import { isAdminRequest } from './auth.js'

const sessions = new Map<string, { cookie: string; expiresAt: number }>()
const COOKIE = 'crane_magpie_session'
const SESSION_TTL_MS = 8 * 60 * 60 * 1000
/** 超过这个数量才做一次全量清理，避免每次请求都遍历。 */
const SWEEP_THRESHOLD = 64
/** 硬上限：防止有人反复请求把内存撑爆。 */
const MAX_SESSIONS = 512

/**
 * 清理过期 session。
 *
 * 原先只在"再次访问同一个 id"时才删，管理员关掉页面后条目会永久留在内存里。
 * 这里按容量触发全量清理，保证长期运行时内存不会单调增长。
 */
function sweepExpired(now = Date.now()): void {
  if (sessions.size <= SWEEP_THRESHOLD) return
  for (const [id, session] of sessions) if (session.expiresAt <= now) sessions.delete(id)
  // 全都没过期但已经超上限：按插入顺序淘汰最旧的。
  if (sessions.size >= MAX_SESSIONS) {
    for (const id of sessions.keys()) {
      sessions.delete(id)
      if (sessions.size < MAX_SESSIONS) break
    }
  }
}

function currentSession(request: FastifyRequest): { id: string; cookie: string } | undefined {
  const raw = request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE}=`))
  const id = raw?.slice(COOKIE.length + 1)
  if (!id || !/^[A-Za-z0-9_-]{43}$/.test(id)) return undefined
  const session = sessions.get(id)
  if (!session || session.expiresAt <= Date.now()) {
    if (session) sessions.delete(id)
    return undefined
  }
  return { id, cookie: session.cookie }
}

async function createSession(config: AppConfig): Promise<{ id: string; cookie: string }> {
  if (!config.magpieWebKey) throw new ApiError('MAGPIE_ADMIN_NOT_CONFIGURED', 503)
  const response = await fetch(`${config.magpieWebUrl}/?k=${config.magpieWebKey}`, { redirect: 'manual' })
  const cookie = response.headers.getSetCookie()[0]?.split(';')[0]
  if (!cookie) throw new ApiError('MAGPIE_ADMIN_UNAVAILABLE', 502, true)
  sweepExpired()
  const id = randomBytes(32).toString('base64url')
  sessions.set(id, { cookie, expiresAt: Date.now() + SESSION_TTL_MS })
  return { id, cookie }
}

function upstreamHeaders(request: FastifyRequest, cookie: string): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(request.headers)) {
    if (['host', 'authorization', 'cookie', 'content-length', 'connection', 'transfer-encoding'].includes(key)) continue
    if (Array.isArray(value)) for (const item of value) headers.append(key, item)
    else if (value !== undefined) headers.append(key, String(value))
  }
  headers.set('cookie', cookie)
  headers.set('accept-encoding', 'identity')
  return headers
}

function rewriteLocation(value: string | null, webUrl: string): string | undefined {
  if (!value) return undefined
  if (value.startsWith(webUrl)) return `/magpie${value.slice(webUrl.length)}`
  if (value.startsWith('/')) return `/magpie${value}`
  return value
}

export function registerMagpieAdminProxy(app: FastifyInstance, config: AppConfig): void {
  app.get('/magpie', async (_request, reply) => reply.redirect('/magpie/'))
  app.all('/magpie/*', async (request, reply) => proxyMagpie(request, reply, config))

  /**
   * Magpie 前端用的是**绝对根路径** `/api/...`（见 kernel.js 与页面里的
   * `<script src="boot.js">` 相对引用），它假定自己挂在站点根上。
   *
   * 我们把它挂在 `/magpie/` 下，于是 iframe 里的 `fetch('/api/providers')`
   * 会打到 `https://host/api/providers` —— 那是 Crane Cloud 自己的命名空间，
   * 返回 404，界面就永远停在骨架屏。
   *
   * 这里把根路径的 `/api/*` 也转发给 Magpie。只匹配 Magpie 真正使用的子路径，
   * 避免抢占 Crane 的 `/api/v1/*` 与 `/api/auth/*`。
   */
  app.all('/api/:section/*', async (request, reply) => {
    if (!MAGPIE_API_SECTIONS.has((request.params as { section: string }).section)) {
      throw new ApiError('NOT_FOUND', 404)
    }
    return proxyMagpie(request, reply, config)
  })
  app.all('/api/:section', async (request, reply) => {
    if (!MAGPIE_API_SECTIONS.has((request.params as { section: string }).section)) {
      throw new ApiError('NOT_FOUND', 404)
    }
    return proxyMagpie(request, reply, config)
  })
}

/** Magpie 前端会请求的根级 API 段。Crane 自己的 v1/auth 不在此列。 */
const MAGPIE_API_SECTIONS = new Set([
  'state',
  'providers',
  'library',
  'settings',
  'plugins',
  'update',
  'gateway',
  'agents',
])

async function proxyMagpie(
  request: FastifyRequest,
  reply: FastifyReply,
  config: AppConfig,
): Promise<unknown> {
  /**
   * 鉴权：admin 会话，或本代理自己签发的 magpie 会话。
   *
   * 只校验 admin 会话是不够的：iframe 里的子资源请求在部分浏览器下
   * 不会带上 Path=/ 的 admin cookie（例如 SameSite=Strict + iframe 组合），
   * 结果就是页面能打开、API 全 401、界面永远停在骨架屏。
   * magpie 会话是我们自己签发的，拿到它就说明此前已经通过 admin 鉴权。
   */
  if (!isAdminRequest(request, config) && !currentSession(request)) {
    throw new ApiError('ADMIN_AUTH_REQUIRED', 401)
  }
  let session = currentSession(request)
  if (!session) session = await createSession(config)
  const url = new URL(request.url, config.magpieWebUrl)
    // `/magpie/x` → `/x`；根路径的 `/api/x` 原样透传（Magpie 自己就用这个路径）。
    url.pathname = url.pathname === '/magpie'
      ? '/'
      : url.pathname.startsWith('/magpie/')
        ? url.pathname.slice('/magpie'.length) || '/'
        : url.pathname
    url.searchParams.delete('k')
    let response: Response
    try {
      const body = request.body === undefined ? undefined : Buffer.isBuffer(request.body) ? new Uint8Array(request.body) : JSON.stringify(request.body)
      const requestInit: RequestInit = {
        method: request.method,
        headers: upstreamHeaders(request, session.cookie),
        redirect: 'manual',
        ...(body !== undefined ? { body } : {}),
      }
      response = await fetch(url, requestInit)
    } catch {
      throw new ApiError('MAGPIE_ADMIN_UNAVAILABLE', 502, true)
    }
    reply.code(response.status)
    response.headers.forEach((value, key) => {
      if (['set-cookie', 'content-length', 'connection', 'transfer-encoding', 'content-encoding'].includes(key)) return
      reply.header(key, key === 'location' ? rewriteLocation(value, config.magpieWebUrl) : value)
    })
    // SameSite=Lax 而非 Strict：管理页用同源 iframe 嵌 Magpie，
    // Strict 在部分浏览器的子框架请求里不会带上 cookie，导致 API 全部 401。
    // Path 仍限定在 /magpie，不扩大作用域。
    reply.header('set-cookie', `${COOKIE}=${session.id}; HttpOnly; SameSite=Lax; Path=/magpie; Secure; Max-Age=28800`)
    if (!response.body) return reply.send()
    return reply.send(Readable.fromWeb(response.body as ReadableStream))
}
