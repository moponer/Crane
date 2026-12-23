import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import { ApiError } from '../errors.js'
import type { RemoteStore } from '../store/types.js'
import type { RemoteGateway } from '../gateway.js'
import type { ModelService } from '../models/service.js'
import type { ModelHealthProbe } from '../models/health.js'
import type { WalletService } from '../wallet/service.js'
import type { MarketplaceService } from '../marketplace/service.js'
import { marketplaceReviewSchema, marketplaceTakedownSchema } from '../marketplace/types.js'
import { AuditLog } from './audit.js'
import { checkAdminCredentials, createAdminSession, isAdminSession, requireAdminSession, adminSessionCookieName } from './auth.js'
import { adminPage } from './page.js'

function requireAdmin(request: FastifyRequest, config: AppConfig): void {
  requireAdminSession(request, config)
}

/** 服务端登录 Magpie 管理页，拿到只用于本次调用的会话 Cookie。 */
async function magpieWebSession(config: AppConfig): Promise<string> {
  if (!config.magpieWebKey) throw new ApiError('MAGPIE_ADMIN_NOT_CONFIGURED', 503)
  const signIn = await fetch(`${config.magpieWebUrl}/?k=${encodeURIComponent(config.magpieWebKey)}`, { redirect: 'manual' })
  const cookie = signIn.headers.get('set-cookie')?.split(';')[0]
  if (!cookie) throw new ApiError('MAGPIE_ADMIN_UNAVAILABLE', 502, true)
  return cookie
}

export function registerAdminRoutes(app: FastifyInstance, pool: Pool, store: RemoteStore, gateway: RemoteGateway, models: ModelService, config: AppConfig, wallet: WalletService, market: MarketplaceService, healthProbe?: ModelHealthProbe): void {
  const audit = new AuditLog(pool)
  const operator = config.adminUser ?? 'admin'
  const recordAudit = (entry: Parameters<AuditLog['record']>[0]) =>
    audit.record({ ...entry, operator: entry.operator || operator }, error => {
      app.log.error({ err: error, action: entry.action }, 'admin audit write failed')
    })

  app.get('/admin', async (_request, reply) => reply.redirect('/admin/'))
  app.get('/admin/', async (request, reply) => reply.type('text/html; charset=utf-8').send(isAdminSession(request, config) ? adminPage : adminLoginPage))

  app.post('/admin/login', async (request, reply) => {
    const { username, password } = z.object({ username: z.string().min(1).max(128), password: z.string().min(1).max(256) }).strict().parse(request.body)
    if (!checkAdminCredentials(config, username, password, request.ip)) throw new ApiError('ADMIN_AUTH_REQUIRED', 401)
    const session = createAdminSession(config)
    reply.header('set-cookie', `${adminSessionCookieName}=${session.token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${session.maxAge}`)
    return { status: 'signed-in' }
  })

  app.post('/admin/logout', async (_request, reply) => {
    reply.header('set-cookie', `${adminSessionCookieName}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`)
    return { status: 'signed-out' }
  })

  app.get('/v1/admin/overview', async request => {
    requireAdmin(request, config)
    const [users, devices, usage] = await Promise.all([
      pool.query('SELECT count(*)::int AS count FROM "user"'),
      pool.query('SELECT count(*)::int AS count FROM remote_devices WHERE revoked_at IS NULL'),
      pool.query('SELECT coalesce(sum(total_tokens),0)::bigint AS tokens FROM model_usage WHERE created_at >= $1::timestamptz', [`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`]),
    ])
    return {
      users: users.rows[0].count,
      devices: devices.rows[0].count,
      onlineDevices: [...gateway.peers.keys()].length,
      tokensToday: Number(usage.rows[0].tokens),
      models: models.catalog.filter(model => model.enabled).length,
      magpieConfigured: models.configured,
    }
  })

  app.get('/v1/admin/users', async request => {
    requireAdmin(request, config)
    const result = await pool.query(`SELECT u.id,u.email,u.name,u."createdAt",u.status,u.suspended_reason,
      coalesce(w.balance_micros,0)::bigint AS balance_micros,
      coalesce(w.frozen_micros,0)::bigint AS frozen_micros,
      s.daily_free_tokens
      FROM "user" u
      LEFT JOIN account_wallet w ON w.account_id=u.id
      LEFT JOIN account_model_settings s ON s.account_id=u.id
      ORDER BY u."createdAt" DESC LIMIT 200`)
    return {
      items: result.rows.map(row => ({
        id: row.id,
        email: row.email,
        name: row.name,
        createdAt: row.createdAt,
        status: row.status,
        suspendedReason: row.suspended_reason,
        balanceMicros: Number(row.balance_micros),
        frozenMicros: Number(row.frozen_micros),
        dailyFreeTokens: row.daily_free_tokens === null ? null : Number(row.daily_free_tokens),
      })),
    }
  })

  app.post('/v1/admin/users/:accountId/status', async request => {
    requireAdmin(request, config)
    const { accountId } = z.object({ accountId: z.string().min(1).max(128) }).parse(request.params)
    const body = z.object({ status: z.enum(['active', 'suspended']), reason: z.string().max(512).optional() }).strict().parse(request.body)
    const result = await pool.query('UPDATE "user" SET status=$2,suspended_reason=$3 WHERE id=$1 RETURNING id,status', [
      accountId, body.status, body.status === 'suspended' ? body.reason ?? null : null,
    ])
    if (!result.rowCount) throw new ApiError('ACCOUNT_NOT_FOUND', 404)
    // 停用后立刻踢掉现有 WebSocket，不能等它自己断。
    if (body.status === 'suspended') gateway.disconnectAccount(accountId, 4003, 'ACCOUNT_SUSPENDED')
    await recordAudit({
      operator,
      action: body.status === 'suspended' ? 'user.suspend' : 'user.restore',
      targetAccount: accountId,
      detail: body.reason ? { reason: body.reason } : undefined,
      ip: request.ip,
    })
    return { status: body.status }
  })

  app.post('/v1/admin/users/:accountId/topup', async request => {
    requireAdmin(request, config)
    const { accountId } = z.object({ accountId: z.string().min(1).max(128) }).parse(request.params)
    const body = z.object({
      amountYuan: z.number().positive().max(1_000_000),
      note: z.string().max(512).optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
    }).strict().parse(request.body)
    const amountMicros = Math.round(body.amountYuan * 1_000_000)
    const snapshot = await wallet.topUp(accountId, amountMicros, operator, body.note, body.idempotencyKey)
    await recordAudit({
      operator,
      action: 'user.topup',
      targetAccount: accountId,
      detail: { amountMicros, note: body.note ?? null, idempotencyKey: body.idempotencyKey ?? null },
      ip: request.ip,
    })
    return snapshot
  })

  app.post('/v1/admin/users/:accountId/quota', async request => {
    requireAdmin(request, config)
    const { accountId } = z.object({ accountId: z.string().min(1).max(128) }).parse(request.params)
    const body = z.object({ dailyFreeTokens: z.number().int().min(0).max(1_000_000_000).nullable() }).strict().parse(request.body)
    await pool.query(`INSERT INTO account_model_settings(account_id,daily_free_tokens)
      VALUES($1,$2) ON CONFLICT(account_id) DO UPDATE SET daily_free_tokens=EXCLUDED.daily_free_tokens,updated_at=now()`,
    [accountId, body.dailyFreeTokens])
    await recordAudit({
      operator,
      action: 'user.quota',
      targetAccount: accountId,
      detail: { dailyFreeTokens: body.dailyFreeTokens },
      ip: request.ip,
    })
    return { dailyFreeTokens: body.dailyFreeTokens }
  })

  app.post('/v1/admin/users/:accountId/password', async request => {
    requireAdmin(request, config)
    const { accountId } = z.object({ accountId: z.string().min(1).max(128) }).parse(request.params)
    const body = z.object({ password: z.string().min(8).max(256) }).strict().parse(request.body)
    if (!/[A-Za-z]/.test(body.password) || !/[0-9]/.test(body.password)) {
      throw new ApiError('WEAK_PASSWORD', 400)
    }
    const account = await pool.query(`SELECT id FROM account WHERE "userId"=$1 AND "providerId"='credential'`, [accountId])
    if (!account.rowCount) throw new ApiError('PASSWORD_ACCOUNT_NOT_FOUND', 404)
    // 用 Better Auth 自己的哈希函数，避免和它的算法分叉。
    const { hashPassword } = await import('better-auth/crypto')
    const hashed = await hashPassword(body.password)
    await pool.query(`UPDATE account SET password=$2, "updatedAt"=now() WHERE "userId"=$1 AND "providerId"='credential'`, [accountId, hashed])
    // 自增会话版本并删除现有 session，强制所有端重新登录。
    await pool.query('UPDATE "user" SET session_version=session_version+1 WHERE id=$1', [accountId])
    await pool.query('DELETE FROM session WHERE "userId"=$1', [accountId])
    gateway.disconnectAccount(accountId, 4003, 'PASSWORD_RESET')
    await recordAudit({ operator, action: 'user.password_reset', targetAccount: accountId, ip: request.ip })
    return { status: 'reset' }
  })

  app.get('/v1/admin/audit', async request => {
    requireAdmin(request, config)
    const query = z.object({
      limit: z.coerce.number().int().min(1).max(200).default(50),
      account: z.string().max(128).optional(),
      before: z.string().max(32).optional(),
    }).parse(request.query)
    return { items: await audit.list(query) }
  })

  app.get('/v1/admin/users/:accountId/ledger', async request => {
    requireAdmin(request, config)
    const { accountId } = z.object({ accountId: z.string().min(1).max(128) }).parse(request.params)
    const query = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(request.query)
    return { items: await wallet.ledger(accountId, query.limit) }
  })

  app.get('/v1/admin/usage/trend', async request => {
    requireAdmin(request, config)
    const query = z.object({ days: z.coerce.number().int().min(1).max(90).default(14) }).parse(request.query)
    const result = await pool.query(`SELECT to_char(created_at::date,'YYYY-MM-DD') AS day,
      count(*)::int AS requests,
      coalesce(sum(total_tokens),0)::bigint AS tokens,
      coalesce(sum(cost_micros),0)::bigint AS cost_micros,
      count(*) FILTER (WHERE cost_micros=0)::int AS free_requests
      FROM model_usage WHERE created_at >= now() - ($1 || ' days')::interval
      GROUP BY 1 ORDER BY 1 DESC`, [String(query.days)])
    return { items: result.rows.map(row => ({ ...row, tokens: Number(row.tokens), cost_micros: Number(row.cost_micros) })) }
  })

  app.get('/v1/admin/devices', async request => {
    requireAdmin(request, config)
    const result = await pool.query(`SELECT device_id,owner_account,descriptor,revoked_at,last_seen_at FROM remote_devices ORDER BY created_at DESC LIMIT 500`)
    return {
      items: result.rows.map(row => ({
        deviceId: row.device_id,
        accountId: row.owner_account,
        name: row.descriptor.name,
        role: row.descriptor.role,
        platform: row.descriptor.platform,
        clientVersion: row.descriptor.clientVersion,
        revoked: row.revoked_at !== null,
        online: gateway.isOnline(row.device_id),
        lastSeenAt: Number(row.last_seen_at),
      })),
    }
  })

  app.post('/v1/admin/devices/:deviceId/revoke', async request => {
    requireAdmin(request, config)
    const { deviceId } = z.object({ deviceId: z.uuid() }).parse(request.params)
    const device = await store.get(deviceId)
    await store.revokeAccount(device.ownerAccount, deviceId)
    await recordAudit({
      operator,
      action: 'device.revoke',
      targetAccount: device.ownerAccount,
      targetDevice: deviceId,
      ip: request.ip,
    })
    return { status: 'revoked' }
  })

  app.get('/v1/admin/models', async request => {
    requireAdmin(request, config)
    return { items: models.catalog }
  })

  app.post('/v1/admin/models/:modelId/enabled', async request => {
    requireAdmin(request, config)
    const { modelId } = z.object({ modelId: z.string().max(64) }).parse(request.params)
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(request.body)
    await models.setEnabled(modelId, enabled)
    // 手动重新启用给一次新的机会：从 0 次连续失败开始重新计数。
    if (enabled && healthProbe) await healthProbe.resetFailures(modelId)
    return { status: 'ok' }
  })

  app.post('/v1/admin/models', async request => {
    requireAdmin(request, config)
    await models.upsert(request.body)
    return { status: 'ok' }
  })

  app.delete('/v1/admin/models/:modelId', async request => {
    requireAdmin(request, config)
    const { modelId } = z.object({ modelId: z.string().max(64) }).parse(request.params)
    await models.remove(modelId)
    return { status: 'ok' }
  })

  // 服务端模型健康：定时探测各模型能否出字，连续失败到阈值自动下架（enabled=false），
  // 之后 state()/resolve() 都不会再把这个模型下发给账号。
  app.get('/v1/admin/models/health', async request => {
    requireAdmin(request, config)
    if (!healthProbe) throw new ApiError('MODEL_HEALTH_NOT_CONFIGURED', 503)
    return { items: await healthProbe.snapshot() }
  })

  app.post('/v1/admin/models/health/probe', async request => {
    requireAdmin(request, config)
    if (!healthProbe) throw new ApiError('MODEL_HEALTH_NOT_CONFIGURED', 503)
    const result = await healthProbe.run()
    await recordAudit({
      operator,
      action: 'model.probe',
      detail: { checked: result.checked, failed: result.failed, autoDisabled: result.autoDisabled },
      ip: request.ip,
    })
    return result
  })

  // 扩展市场：投稿审核、下架与恢复。公开索引只消费 published 状态。
  app.get('/v1/admin/marketplace', async request => {
    requireAdmin(request, config)
    return { items: await market.adminList() }
  })

  app.post('/v1/admin/marketplace/versions/:id/:version/review', async request => {
    requireAdmin(request, config)
    const params = z.object({
      id: z.string().min(1).max(64),
      version: z.string().min(1).max(32),
    }).parse(request.params)
    const body = marketplaceReviewSchema.parse(request.body)
    await market.review(params.id, params.version, body.decision, body.reason, operator)
    await recordAudit({
      operator,
      action: body.decision === 'publish' ? 'marketplace.publish' : 'marketplace.reject',
      detail: { id: params.id, version: params.version, reason: body.reason ?? null },
      ip: request.ip,
    })
    return { status: 'ok' }
  })

  app.post('/v1/admin/marketplace/:id/takedown', async request => {
    requireAdmin(request, config)
    const { id } = z.object({ id: z.string().min(1).max(64) }).parse(request.params)
    const body = marketplaceTakedownSchema.parse(request.body)
    await market.takedown(id, body.version, body.allVersions === true, body.reason, operator)
    await recordAudit({
      operator,
      action: 'marketplace.takedown',
      detail: { id, version: body.version ?? null, allVersions: body.allVersions === true, reason: body.reason },
      ip: request.ip,
    })
    return { status: 'ok' }
  })

  app.post('/v1/admin/marketplace/:id/restore', async request => {
    requireAdmin(request, config)
    const { id } = z.object({ id: z.string().min(1).max(64) }).parse(request.params)
    await market.restore(id, operator)
    await recordAudit({ operator, action: 'marketplace.restore', detail: { id }, ip: request.ip })
    return { status: 'ok' }
  })

  app.get('/v1/admin/usage', async request => {
    requireAdmin(request, config)
    const query = z.object({
      accountId: z.string().max(128).optional(),
      modelId: z.string().max(64).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(100),
    }).parse(request.query)
    const filters = ['1=1']
    const values: unknown[] = []
    if (query.accountId) { values.push(query.accountId); filters.push(`u.account_id=$${values.length}`) }
    if (query.modelId) { values.push(query.modelId); filters.push(`u.model_id=$${values.length}`) }
    values.push(query.limit)
    const result = await pool.query(`SELECT u.request_id,u.account_id,u.model_id,u.status,u.prompt_tokens,
      u.completion_tokens,u.cached_tokens,u.total_tokens,u.cost_micros,u.error_code,u.created_at,u.completed_at,
      usr.email AS account_email FROM model_usage u LEFT JOIN "user" usr ON usr.id=u.account_id
      WHERE ${filters.join(' AND ')} ORDER BY u.created_at DESC LIMIT $${values.length}`, values)
    return { items: result.rows }
  })

  app.get('/v1/admin/magpie/models', async request => {
    requireAdmin(request, config)
    if (!config.magpieWebKey) throw new ApiError('MAGPIE_ADMIN_NOT_CONFIGURED', 503)
    const cookie = await magpieWebSession(config)
    // 两处都要：state 给 provider/model 与上下文，/v1/models 给官方定价。
    const [stateResponse, modelsResponse] = await Promise.all([
      fetch(`${config.magpieWebUrl}/api/state`, { headers: { cookie } }),
      // 本机 Magpie gateway 不校验 key（实测无认证返回 200），
      // 所以未配置 MAGPIE_API_KEY 时也要拉价格，否则后台拿不到官方定价。
      fetch(`http://127.0.0.1:3904/v1/models?limit=200`, {
        headers: config.magpieApiKey ? { authorization: `Bearer ${config.magpieApiKey}` } : {},
      }).catch(() => undefined),
    ])
    if (!stateResponse.ok) throw new ApiError('MAGPIE_ADMIN_UNAVAILABLE', 502, true)
    const state = await stateResponse.json() as { options?: any[] }

    /**
     * 上游 `pricing` 是**每 token 的美元**（如 `0.00000015`）。
     * 这里换算成「微元 / 百万 token」，作为新增模型时的默认价：
     *   usdPerToken × 1e6(token) × 汇率 × 1e6(元→微元) = usdPerToken × 汇率 × 1e12
     * 再乘折扣系数，得到对用户的售价。
     */
    const rate = config.usdToCnyRate
    const discount = config.modelPriceDiscount
    const pricing = new Map<string, { inputMicros: number; outputMicros: number; cacheReadMicros: number }>()
    if (modelsResponse?.ok) {
      const body = await modelsResponse.json() as { data?: any[] }
      for (const model of body.data ?? []) {
        const raw = model?.pricing
        if (!raw || typeof model?.id !== 'string') continue
        const toMicros = (value: unknown) => {
          const usd = Number(value)
          return Number.isFinite(usd) && usd > 0 ? Math.round(usd * rate * 1e12 * discount) : 0
        }
        pricing.set(model.id, {
          inputMicros: toMicros(raw.prompt),
          outputMicros: toMicros(raw.completion),
          cacheReadMicros: toMicros(raw.input_cache_read),
        })
      }
    }

    return {
      // 汇率与折扣一并返回，后台界面据此展示"原价 / 建议售价"。
      pricingContext: { usdToCnyRate: rate, discount },
      items: (state.options ?? []).flatMap(option => {
        const id = option.ref ?? (typeof option.value === 'string' ? option.value.replace(/^magpie\//, '') : '')
        if (!id) return []
        const suggested = pricing.get(id)
        return [{
          id,
          name: option.label ?? id,
          contextWindow: option.context,
          capabilities: option.capabilities ?? [],
          reasoningLevels: option.reasoningLevels ?? [],
          // 上游给了 pricing 才有建议价；完全没有该字段表示"未知"，
          // 不能当成免费——否则收费模型会被静默白送。
          ...(suggested
            ? {
                suggestedInputPriceMicrosPerMillion: suggested.inputMicros,
                suggestedOutputPriceMicrosPerMillion: suggested.outputMicros,
                suggestedCacheReadPriceMicrosPerMillion: suggested.cacheReadMicros,
                priceKnown: true,
              }
            : { priceKnown: false }),
        }]
      }),
    }
  })

  app.get('/v1/admin/magpie/providers', async request => {
    requireAdmin(request, config)
    const cookie = await magpieWebSession(config)
    const response = await fetch(`${config.magpieWebUrl}/api/providers`, { headers: { cookie } })
    if (!response.ok) throw new ApiError('MAGPIE_ADMIN_UNAVAILABLE', 502, true)
    const data = await response.json() as any
    const items = Array.isArray(data) ? data : data.providers ?? []
    return {
      items: items.map((provider: any) => ({
        id: provider.id,
        name: provider.name,
        off: Boolean(provider.off),
        modelCount: Array.isArray(provider.models) ? provider.models.length : undefined,
        accountCount: Array.isArray(provider.accounts) ? provider.accounts.length : undefined,
      })),
    }
  })
}

const adminLoginPage = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crane Cloud 管理登录</title><style>
:root{font-family:Inter,system-ui,"Microsoft YaHei",sans-serif;background:#f6f5f2;color:#202124}body{min-height:100vh;display:grid;place-items:center;margin:0;padding:20px}.card{background:white;border:1px solid #e5e2dc;border-radius:16px;padding:32px;max-width:400px;width:100%;box-shadow:0 12px 40px #00000008}h1{font-size:26px;margin:0 0 8px}p{color:#737373;font-size:13px;line-height:1.6}label{display:block;font-size:13px;margin:16px 0 6px}input{width:100%;padding:11px;border:1px solid #d9d5cf;border-radius:7px;font:inherit;box-sizing:border-box}button{width:100%;margin-top:22px;padding:11px;border:0;border-radius:7px;background:#2383e2;color:white;font:inherit;cursor:pointer}button:disabled{opacity:.6}#error{color:#b42318;font-size:13px;margin-top:12px;min-height:20px}small{display:block;color:#737373;margin-top:18px;line-height:1.5}</style></head><body><main class="card"><h1>Crane Cloud 管理</h1><p>使用管理员账号登录。登录后可同时管理 Crane 和 Magpie。</p><form id="login"><label for="username">管理员账号</label><input id="username" name="username" autocomplete="username" required autofocus><label for="password">密码</label><input id="password" name="password" type="password" autocomplete="current-password" required><button type="submit">登录管理后台</button><div id="error" role="alert"></div></form><small>登录使用安全会话 Cookie，不会跳转到另一套登录系统。</small></main><script>
const form=document.getElementById('login');const error=document.getElementById('error');form.addEventListener('submit',async e=>{e.preventDefault();error.textContent='';const button=form.querySelector('button');button.disabled=true;try{const response=await fetch('/admin/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:document.getElementById('username').value,password:document.getElementById('password').value})});const data=await response.json();if(!response.ok)throw new Error(data.message||'账号或密码错误');location.reload()}catch(err){error.textContent=err.message;button.disabled=false}});
</script></body></html>`
