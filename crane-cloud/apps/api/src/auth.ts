import { betterAuth } from 'better-auth'
import { bearer } from 'better-auth/plugins'
import { fromNodeHeaders } from 'better-auth/node'
import type { Pool } from 'pg'
import type { AppConfig } from './config.js'
import { ApiError } from './errors.js'

export function createAuth(pool: Pool, config: AppConfig) {
  return betterAuth({
    database: pool,
    secret: config.authSecret,
    baseURL: config.authUrl,
    trustedOrigins: config.trustedOrigins,
    emailAndPassword: {
      enabled: true,
      // 与方案一致：最少 8 位。强度由登录限流与后台重置时的校验兜底。
      minPasswordLength: 8,
    },
    plugins: [bearer()],
  })
}

export type Auth = ReturnType<typeof createAuth>

/** 账号被停用后，任何已签发 token 都必须立刻失效。 */
export async function assertAccountActive(pool: Pool, accountId: string): Promise<void> {
  const result = await pool.query('SELECT status FROM "user" WHERE id=$1', [accountId])
  const status = result.rows[0]?.status
  if (status === 'suspended') throw new ApiError('ACCOUNT_SUSPENDED', 403)
}

export async function isAccountSuspended(pool: Pool, accountId: string): Promise<boolean> {
  const result = await pool.query('SELECT status FROM "user" WHERE id=$1', [accountId])
  return result.rows[0]?.status === 'suspended'
}

/**
 * 设备 token 路径（`/api/v1/devices*`）不走 Better Auth session，
 * 必须单独校验账号状态，否则停用只挡住了登录，挡不住已注册设备。
 */
export function assertDeviceAccountActive(pool: Pool): (accountId: string) => Promise<void> {
  return async (accountId: string) => {
    await assertAccountActive(pool, accountId)
  }
}

export async function accountIdFromHeaders(
  auth: Auth,
  headers: Parameters<typeof fromNodeHeaders>[0],
  pool?: Pool,
): Promise<string> {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(headers) })
  if (!session?.user.id) throw new ApiError('ACCOUNT_AUTH_REQUIRED', 401)
  if (pool) await assertAccountActive(pool, session.user.id)
  return session.user.id
}
