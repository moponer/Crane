import { z } from 'zod'

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.url(),
  PUBLIC_URL: z.url(),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  TRUSTED_ORIGINS: z.string().default(''),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(3600).max(31536000).default(2592000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  MAGPIE_BASE_URL: z.string().default(''),
  MAGPIE_API_KEY: z.string().default(''),
  MAGPIE_WEB_URL: z.string().default('http://127.0.0.1:3905'),
  MODEL_CATALOG_FILE: z.string().default(''),
  FREE_DAILY_TOKEN_QUOTA: z.coerce.number().int().min(0).max(1000000000).default(10000000),
  /** 美元 → 人民币汇率，用于把上游官方价折算成售价。 */
  USD_TO_CNY_RATE: z.coerce.number().positive().max(100).default(7.2),
  /** 售价相对官方价的折扣系数：0.8 表示八折。 */
  MODEL_PRICE_DISCOUNT: z.coerce.number().positive().max(10).default(0.8),
  ADMIN_API_KEY: z.string().default(''),
  MAGPIE_WEB_KEY: z.string().default(''),
  ADMIN_USER: z.string().default(''),
  ADMIN_PASSWORD: z.string().default(''),
  /**
   * 发布目录：桌面端内置更新从这里取 installer.yml 与安装包。
   * 空表示不提供更新源；Web 管理页可上传安装包并生成清单。
   */
  UPDATE_ASSETS_DIR: z.string().default(''),
  /**
   * 登录失败锁定。默认开启；联调期可用 `LOGIN_LOCKOUT=off` 关闭。
   * 关闭后仍保留每分钟 20 次的通用限流，防止被打爆。
   */
  LOGIN_LOCKOUT: z.enum(['on', 'off']).default('on'),
  /** 服务端模型健康探测的间隔（毫秒）；0 表示关闭定时探测。实测一轮约 1.2 万 prompt token，默认 6 小时。 */
  MODEL_HEALTH_PROBE_INTERVAL_MS: z.coerce.number().int().min(0).max(86400000).default(21600000),
})

export type AppConfig = Readonly<{
  databaseUrl: string
  authSecret: string
  authUrl: string
  publicUrl: string
  host: string
  port: number
  trustedOrigins: string[]
  accessTokenTtlMs: number
  refreshTokenTtlMs: number
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace'
  trustProxy: boolean
  magpieBaseUrl: string | undefined
  magpieWebUrl: string
  modelCatalogFile: string | undefined
  freeDailyTokenQuota: number
  usdToCnyRate: number
  modelPriceDiscount: number
  adminApiKey: string | undefined
  magpieWebKey: string | undefined
  magpieApiKey: string | undefined
  adminUser: string | undefined
  adminPassword: string | undefined
  loginLockout: boolean
  updateAssetsDir: string | undefined
  modelHealthProbeIntervalMs: number
}>

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env)
  const publicUrl = new URL(parsed.PUBLIC_URL)
  if (!['http:', 'https:'].includes(publicUrl.protocol) || publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash || publicUrl.username || publicUrl.password) {
    throw new Error('PUBLIC_URL must be an HTTP(S) origin without credentials, path, query or fragment.')
  }
  const magpieBaseUrl = parsed.MAGPIE_BASE_URL ? new URL(parsed.MAGPIE_BASE_URL) : undefined
  if (magpieBaseUrl && (!['http:', 'https:'].includes(magpieBaseUrl.protocol) || magpieBaseUrl.username || magpieBaseUrl.password)) {
    throw new Error('MAGPIE_BASE_URL must be an HTTP(S) URL without embedded credentials.')
  }
  const magpieWebUrl = new URL(parsed.MAGPIE_WEB_URL)
  if (!['http:', 'https:'].includes(magpieWebUrl.protocol) || magpieWebUrl.username || magpieWebUrl.password) {
    throw new Error('MAGPIE_WEB_URL must be an HTTP(S) URL without embedded credentials.')
  }
  return Object.freeze({
    databaseUrl: parsed.DATABASE_URL,
    authSecret: parsed.BETTER_AUTH_SECRET,
    authUrl: parsed.BETTER_AUTH_URL,
    publicUrl: publicUrl.origin,
    host: parsed.HOST,
    port: parsed.PORT,
    trustedOrigins: parsed.TRUSTED_ORIGINS.split(',').map(value => value.trim()).filter(Boolean),
    accessTokenTtlMs: parsed.ACCESS_TOKEN_TTL_SECONDS * 1000,
    refreshTokenTtlMs: parsed.REFRESH_TOKEN_TTL_SECONDS * 1000,
    logLevel: parsed.LOG_LEVEL,
    trustProxy: parsed.TRUST_PROXY === 'true',
    magpieBaseUrl: magpieBaseUrl?.toString().replace(/\/$/, ''),
    magpieWebUrl: magpieWebUrl.toString().replace(/\/$/, ''),
    modelCatalogFile: parsed.MODEL_CATALOG_FILE || undefined,
    freeDailyTokenQuota: parsed.FREE_DAILY_TOKEN_QUOTA,
    usdToCnyRate: parsed.USD_TO_CNY_RATE,
    modelPriceDiscount: parsed.MODEL_PRICE_DISCOUNT,
    adminApiKey: parsed.ADMIN_API_KEY || undefined,
    magpieWebKey: parsed.MAGPIE_WEB_KEY || undefined,
    magpieApiKey: parsed.MAGPIE_API_KEY || undefined,
    adminUser: parsed.ADMIN_USER || undefined,
    adminPassword: parsed.ADMIN_PASSWORD || undefined,
    loginLockout: parsed.LOGIN_LOCKOUT === 'on',
    updateAssetsDir: parsed.UPDATE_ASSETS_DIR || undefined,
    modelHealthProbeIntervalMs: parsed.MODEL_HEALTH_PROBE_INTERVAL_MS,
  })
}
