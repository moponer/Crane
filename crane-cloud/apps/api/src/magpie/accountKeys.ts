import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import type { Pool } from 'pg'
import type { AppConfig } from '../config.js'
import { ApiError } from '../errors.js'

export type MagpieGatewayKey = {
  id: string
  name: string
  off?: boolean
  expires?: string
  secret?: string
}

type CallerKeysResponse = {
  keys?: MagpieGatewayKey[]
}

type CopyKeyResponse = {
  secret?: string
}

const KEY_NAME_PREFIX = 'crane-account-'
const SECRET_SALT = 'crane-account-gateway-key'
const SESSION_TTL_MS = 6 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 10_000

export function gatewayKeyName(accountId: string): string {
  return `${KEY_NAME_PREFIX}${accountId}`
}

export function encryptGatewaySecret(secret: string, key: Buffer): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return [
    'v1',
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.')
}

export function decryptGatewaySecret(payload: string, key: Buffer): string {
  const [version, iv, tag, data] = payload.split('.')
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('unsupported gateway secret format')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8')
}

/**
 * Provisions and caches one Magpie gateway key per Crane account.
 *
 * Magpie's admin page is a small web app: sign in with `?k=<MAGPIE_WEB_KEY>`,
 * then use `/api/caller-keys/*`. A key is created lazily on the account's first
 * model request, limited to that account's daily token allowance, and its
 * secret is kept encrypted in `account_gateway_keys`.
 */
export class AccountGatewayKeyService {
  private readonly secretKey: Buffer
  private readonly cache = new Map<string, string>()
  private readonly inflight = new Map<string, Promise<string>>()
  private cookie: { value: string; at: number } | null = null
  private readonly fetchImpl: typeof fetch

  constructor(
    private readonly pool: Pool,
    private readonly config: AppConfig,
    options: { fetch?: typeof fetch } = {},
  ) {
    if (!config.magpieWebUrl) throw new Error('MAGPIE_WEB_URL is required for per-account gateway keys')
    this.secretKey = scryptSync(config.authSecret, SECRET_SALT, 32)
    this.fetchImpl = options.fetch ?? fetch
  }

  /** Returns the account's gateway key secret, provisioning one when needed. */
  async secretFor(accountId: string): Promise<string> {
    const cached = this.cache.get(accountId)
    if (cached) return cached

    const running = this.inflight.get(accountId)
    if (running) return running

    const task = this.resolve(accountId)
      .then(secret => {
        this.cache.set(accountId, secret)
        return secret
      })
      .finally(() => this.inflight.delete(accountId))
    this.inflight.set(accountId, task)
    return task
  }

  /** Drops a cached key so the next request reprovisions it (used on upstream 401). */
  invalidate(accountId: string): void {
    this.cache.delete(accountId)
  }

  private async resolve(accountId: string): Promise<string> {
    const stored = await this.pool.query<{ magpie_key_id: string; magpie_key_secret: string }>(
      'SELECT magpie_key_id,magpie_key_secret FROM account_gateway_keys WHERE account_id=$1',
      [accountId],
    )
    if (stored.rows[0]) {
      try {
        return decryptGatewaySecret(stored.rows[0].magpie_key_secret, this.secretKey)
      } catch {
        // 密钥格式或加密密钥已变化：删掉旧行，重新签发一把可用的 key。
        await this.pool.query('DELETE FROM account_gateway_keys WHERE account_id=$1', [accountId])
      }
    }

    try {
      return await this.provision(accountId)
    } catch (error) {
      throw new ApiError('MODEL_KEY_UNAVAILABLE', 503, true, {
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private async provision(accountId: string): Promise<string> {
    const name = gatewayKeyName(accountId)
    let key = await this.findKey(name)
    if (!key) {
      await this.magpie('caller-keys/add-key', { name })
      key = await this.findKey(name)
    }
    if (!key) throw new Error('magpie did not return the created gateway key')

    await this.magpie('caller-keys/limit-key', {
      key: key.id,
      limit: { period: 'day', tokens: await this.dailyTokens(accountId) },
    })

    const copied = await this.magpie<CopyKeyResponse>('caller-keys/copy-key', { key: key.id })
    if (!copied.secret) throw new Error('magpie did not return the gateway key secret')

    await this.pool.query(
      `INSERT INTO account_gateway_keys(account_id,magpie_key_id,magpie_key_secret)
       VALUES($1,$2,$3) ON CONFLICT(account_id) DO UPDATE SET
       magpie_key_id=EXCLUDED.magpie_key_id,
       magpie_key_secret=EXCLUDED.magpie_key_secret,
       updated_at=now()`,
      [accountId, key.id, encryptGatewaySecret(copied.secret, this.secretKey)],
    )
    return copied.secret
  }

  private async dailyTokens(accountId: string): Promise<number> {
    const result = await this.pool.query<{ daily_free_tokens: string | null }>(
      'SELECT daily_free_tokens FROM account_model_settings WHERE account_id=$1',
      [accountId],
    )
    const override = result.rows[0]?.daily_free_tokens
    const tokens = override === null || override === undefined ? this.config.freeDailyTokenQuota : Number(override)
    return Math.max(1, Number.isFinite(tokens) ? tokens : this.config.freeDailyTokenQuota)
  }

  private async findKey(name: string): Promise<MagpieGatewayKey | undefined> {
    const response = await this.magpie<CallerKeysResponse>('caller-keys')
    const now = Date.now()
    return (response.keys ?? [])
      .filter(key => {
        if (key.name !== name || key.off) return false
        if (!key.expires) return true
        const expires = Date.parse(key.expires)
        return Number.isNaN(expires) || expires > now
      })
      .at(-1)
  }

  private async session(): Promise<string> {
    if (this.cookie && Date.now() - this.cookie.at < SESSION_TTL_MS) return this.cookie.value
    const response = await this.fetchImpl(
      `${this.config.magpieWebUrl}/?k=${encodeURIComponent(this.config.magpieWebKey ?? '')}`,
      { redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
    )
    const header = response.headers.get('set-cookie') ?? ''
    const value = /(magpie_web[^=;\s]*=[^;\s]+)/.exec(header)?.[1]
    if (!value) throw new Error(`magpie web sign-in failed (${response.status})`)
    this.cookie = { value, at: Date.now() }
    return value
  }

  private async magpie<T>(path: string, body?: unknown): Promise<T> {
    const cookie = await this.session()
    const init: RequestInit = {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        cookie,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }
    if (body !== undefined) init.body = JSON.stringify(body)
    const response = await this.fetchImpl(`${this.config.magpieWebUrl}/api/${path}`, init)
    if (response.status === 401) this.cookie = null
    if (!response.ok) throw new Error(`magpie ${path} returned ${response.status}`)
    return (await response.json()) as T
  }
}
