import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { AppConfig } from '../config.js'
import { ApiError } from '../errors.js'

const COOKIE_NAME = 'crane_admin_session'
const SESSION_TTL_MS = 8 * 60 * 60 * 1000
const loginRate = new Map<string, { count: number; until: number }>()

export const adminSessionCookieName = COOKIE_NAME

function signature(config: AppConfig, payload: string): string {
  if (!config.adminApiKey) throw new ApiError('ADMIN_NOT_CONFIGURED', 503)
  return createHmac('sha256', config.adminApiKey).update(payload).digest('base64url')
}

export function createAdminSession(config: AppConfig): { token: string; maxAge: number } {
  const expiresAt = Date.now() + SESSION_TTL_MS
  const payload = `${expiresAt}.${randomBytes(16).toString('base64url')}`
  return { token: `${payload}.${signature(config, payload)}`, maxAge: SESSION_TTL_MS / 1000 }
}

export function isAdminSession(request: FastifyRequest, config: AppConfig): boolean {
  const raw = request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE_NAME}=`))
  const token = raw?.slice(COOKIE_NAME.length + 1)
  if (!token) return false
  const parts = token.split('.')
  if (parts.length !== 3) return false
  const expiresAt = Number(parts[0])
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false
  const payload = `${parts[0]}.${parts[1]}`
  if (!config.adminApiKey) return false
  const expected = Buffer.from(signature(config, payload))
  const actual = Buffer.from(parts[2]!)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function isAdminRequest(request: FastifyRequest, config: AppConfig): boolean {
  if (isAdminSession(request, config)) return true
  if (!config.adminApiKey) return false
  const supplied = request.headers['x-crane-admin-key']
  return typeof supplied === 'string' && Buffer.byteLength(supplied) === Buffer.byteLength(config.adminApiKey) && timingSafeEqual(Buffer.from(supplied), Buffer.from(config.adminApiKey))
}

export function requireAdminSession(request: FastifyRequest, config: AppConfig): void {
  if (!isAdminRequest(request, config)) throw new ApiError('ADMIN_AUTH_REQUIRED', 401)
}

export function checkAdminCredentials(config: AppConfig, username: string, password: string, ip: string): boolean {
  const now = Date.now()
  for (const [key, entry] of loginRate) if (entry.until <= now) loginRate.delete(key)
  const entry = loginRate.get(ip) ?? { count: 0, until: now + 60_000 }
  entry.count += 1
  loginRate.set(ip, entry)
  if (entry.count > 10) throw new ApiError('RATE_LIMITED', 429, true)
  if (!config.adminUser || !config.adminPassword) throw new ApiError('ADMIN_NOT_CONFIGURED', 503)
  const expectedUser = Buffer.from(config.adminUser)
  const expectedPassword = Buffer.from(config.adminPassword)
  const userMatches = expectedUser.length === Buffer.byteLength(username) && timingSafeEqual(expectedUser, Buffer.from(username))
  const passwordMatches = expectedPassword.length === Buffer.byteLength(password) && timingSafeEqual(expectedPassword, Buffer.from(password))
  return userMatches && passwordMatches
}
