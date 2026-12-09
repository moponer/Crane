import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { accountIdFromHeaders, type Auth } from '../auth.js'
import type { ModelService } from '../models/service.js'
import type { WalletService } from './service.js'

export function registerWalletRoutes(app: FastifyInstance, auth: Auth, wallet: WalletService, models: ModelService, pool: Pool): void {
  /**
   * 钱包快照。
   *
   * `/v1/wallet` 是桌面端 `RemoteServerApi.wallet()` 已经在调用的路径，
   * 返回 `{ balance }`（元）。保留它可以让桌面端余额不必改代码就能显示；
   * 新端一律用 `/api/v1/account/wallet`（微元 + 免费额度，信息更全）。
   */
  const snapshotOf = async (headers: FastifyRequest['headers']) => {
    const accountId = await accountIdFromHeaders(auth, headers, pool)
    const [snapshot, used, dailyTokens] = await Promise.all([
      wallet.snapshot(accountId),
      models.tokensUsedToday(accountId),
      models.dailyFreeTokens(accountId),
    ])
    return {
      ...snapshot,
      /**
       * 元字段。
       *
       * 微元只是内部整数存储单位（1 元 = 1,000,000 微元，避免浮点误差）。
       * 客户端不该自己除以一百万——那样每个端都要重复一次换算，
       * 也容易把微元直接显示给用户。这里直接给出元，端上原样渲染即可。
       */
      balance: snapshot.balanceMicros / 1_000_000,
      frozen: snapshot.frozenMicros / 1_000_000,
      available: snapshot.availableMicros / 1_000_000,
      freeQuota: { dailyTokens, usedTokens: used, remainingTokens: Math.max(0, dailyTokens - used) },
    }
  }

  app.get('/api/v1/account/wallet', async request => snapshotOf(request.headers))

  app.get('/v1/wallet', async request => {
    const snapshot = await snapshotOf(request.headers)
    return {
      // 桌面端 `formatBalance` 直接把数字当元渲染，这里必须换算。
      balance: snapshot.balanceMicros / 1_000_000,
      balanceMicros: snapshot.balanceMicros,
      frozenMicros: snapshot.frozenMicros,
      availableMicros: snapshot.availableMicros,
      currency: snapshot.currency,
    }
  })

  app.get('/api/v1/account/wallet/ledger', async request => {
    const accountId = await accountIdFromHeaders(auth, request.headers, pool)
    const query = z.object({
      limit: z.coerce.number().int().min(1).max(200).default(50),
      before: z.string().max(32).optional(),
    }).parse(request.query)
    const items = await wallet.ledger(accountId, query.limit, query.before)
    return { items, nextCursor: items.length === query.limit ? items[items.length - 1]?.id : undefined }
  })

  // 公开定价：只暴露公共 id 与价格，不暴露上游 providerModel。
  app.get('/v1/models/pricing', async request => {
    const accountId = await accountIdFromHeaders(auth, request.headers, pool)
    const state = await models.state(accountId)
    return {
      currency: 'CNY',
      items: state.items.map(model => ({
        id: model.id,
        name: model.name,
        free: model.free,
        available: model.available,
        pricing: model.pricing,
      })),
    }
  })
}
