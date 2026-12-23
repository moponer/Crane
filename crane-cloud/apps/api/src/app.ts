import Fastify, { type FastifyInstance } from 'fastify'
import cors from '@fastify/cors'
import { z } from 'zod'
import type { Pool } from 'pg'
import { ApiError, errorBody } from './errors.js'
import { registerRoutes } from './routes.js'
import { assertDeviceAccountActive, createAuth, isAccountSuspended } from './auth.js'
import type { AppConfig } from './config.js'
import { PostgresRemoteStore } from './store/postgres.js'
import { RemoteGateway } from './gateway.js'
import { ModelService } from './models/service.js'
import { registerModelRoutes } from './models/routes.js'
import { ModelHealthProbe } from './models/health.js'
import { AccountGatewayKeyService } from './magpie/accountKeys.js'
import { registerAdminRoutes } from './admin/routes.js'
import { registerHomeRoute } from './home.js'
import { registerMagpieAdminProxy } from './admin/magpieProxy.js'
import { WalletService } from './wallet/service.js'
import { registerWalletRoutes } from './wallet/routes.js'
import { BillingReconciler } from './wallet/reconcile.js'
import { registerReconcileRoutes } from './wallet/reconcileRoutes.js'
import { MarketplaceService } from './marketplace/service.js'
import { registerMarketplaceRoutes } from './marketplace/routes.js'
import { registerUpdateRoutes } from './updates/routes.js'

export type CloudApp = {
  fastify: FastifyInstance
  store: PostgresRemoteStore
  gateway: RemoteGateway
  healthProbe: ModelHealthProbe
  close: () => Promise<void>
}

export async function createCloudApp(pool: Pool, config: AppConfig): Promise<CloudApp> {
  const fastify = Fastify({
    logger: { level: config.logLevel },
    // requestTimeout 限的是"接收请求"的时长，不影响流式响应的生成时长，
    // 所以 15s 是合理的防 DoS 值，不要为长回答调大。
    requestTimeout: 15_000,
    trustProxy: config.trustProxy ? 'loopback, linklocal, uniquelocal' : false,
  })
  await fastify.register(cors, {
    origin: config.trustedOrigins.length ? config.trustedOrigins : config.publicUrl,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  })

  /**
   * 安全响应头。
   *
   * 只对我们自己写的页面（落地页、管理后台）注入 CSP。
   * `/magpie/*` 是代理过来的第三方 SPA，它的资源加载策略由上游决定，
   * 强行套我们的 CSP 会在上游换构建方式时把它打白屏，所以跳过。
   *
   * 两个自有页面都是内联 `<script>` 的服务端渲染，没有构建步骤，
   * 因此必须允许 `unsafe-inline`；除此之外不放宽任何来源。
   * Magpie 是同源 iframe（`/magpie/`），所以 `frame-src 'self'`。
   */
  fastify.addHook('onSend', async (request, reply, payload) => {
    const type = String(reply.getHeader('content-type') ?? '')
    if (!type.includes('text/html')) return payload
    if (request.url.startsWith('/magpie')) return payload
    reply.header(
      'content-security-policy',
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "frame-src 'self'",
        "form-action 'self'",
        "base-uri 'none'",
        "object-src 'none'",
      ].join('; '),
    )
    reply.header('x-frame-options', 'SAMEORIGIN')
    reply.header('x-content-type-options', 'nosniff')
    reply.header('referrer-policy', 'same-origin')
    return payload
  })
  fastify.addContentTypeParser(['application/x-www-form-urlencoded', 'multipart/form-data'], { parseAs: 'buffer' }, (_request, body, done) => done(null, body))
  fastify.setErrorHandler((error, request, reply) => {
    if (error instanceof z.ZodError) {
      // 把具体字段带回去：客户端只看到 INVALID_MESSAGE 时无法自查，
      // 服务端日志也只有一条无信息的 400。
      const issues = error.issues.slice(0, 5).map(issue => ({
        path: issue.path.join('.'),
        message: issue.message,
      }))
      request.log.warn({ requestId: request.id, issues }, 'request body failed schema validation')
      return reply.code(400).send({
        error: {
          code: 'INVALID_MESSAGE',
          message: issues.map(issue => `${issue.path}: ${issue.message}`).join('; ') || 'INVALID_MESSAGE',
          requestId: request.id,
          retryable: false,
          details: { issues },
        },
      })
    }
    if (error instanceof ApiError) {
      const result = errorBody(error)
      if (result.status === 429) reply.header('Retry-After', '60')
      return reply.code(result.status).send(result.body)
    }
    // Fastify and its plugins report client mistakes through `statusCode`
    // (payload too large, malformed JSON, unsupported media type...). Burying
    // those under 500 INTERNAL_ERROR makes a fixable request look like an
    // outage, which is exactly what an oversized multimodal chat body did.
    const statusCode = (error as { statusCode?: unknown }).statusCode
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      const code = statusCode === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_REQUEST'
      return reply.code(statusCode).send({
        error: {
          code,
          message: code,
          requestId: request.id,
          retryable: false,
        },
      })
    }
    // Unexpected failures must leave a trace; otherwise the client only sees
    // INTERNAL_ERROR and the server log has nothing to correlate with it.
    request.log.error({ err: error, requestId: request.id }, 'unhandled request error')
    const result = errorBody(error)
    return reply.code(result.status).send(result.body)
  })

  const store = new PostgresRemoteStore(pool, config)
  const auth = createAuth(pool, config)
  const gateway = new RemoteGateway(
    fastify.server,
    store,
    config.publicUrl,
    accountId => isAccountSuspended(pool, accountId),
    { warn: (message, fields) => fastify.log.warn(fields ?? {}, message) },
  )
  const wallet = new WalletService(pool)
  const models = new ModelService(pool, config, undefined, wallet)
  const healthProbe = new ModelHealthProbe(pool, models, config)
  const market = new MarketplaceService(pool, config.publicUrl)
  const gatewayKeys = config.magpieWebKey ? new AccountGatewayKeyService(pool, config) : undefined
  registerModelRoutes(fastify, auth, models, config, pool, gatewayKeys)
  registerMarketplaceRoutes(fastify, auth, market, pool)
  registerUpdateRoutes(fastify, config)
  registerWalletRoutes(fastify, auth, wallet, models, pool)
  registerReconcileRoutes(fastify, config, new BillingReconciler(pool))
  registerAdminRoutes(fastify, pool, store, gateway, models, config, wallet, market, healthProbe)
  registerMagpieAdminProxy(fastify, config)
  registerHomeRoute(fastify)
  registerRoutes(fastify, {
    auth,
    store,
    gateway,
    config,
    pgProbe: async () => { await pool.query('SELECT 1') },
    isSuspended: accountId => isAccountSuspended(pool, accountId),
    assertAccountActive: assertDeviceAccountActive(pool),
  })
  await fastify.ready()

  return {
    fastify,
    store,
    gateway,
    healthProbe,
    close: async () => {
      gateway.close()
      await fastify.close()
    },
  }
}
