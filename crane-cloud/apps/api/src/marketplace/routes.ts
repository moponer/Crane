import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { accountIdFromHeaders, type Auth } from '../auth.js'
import { ApiError } from '../errors.js'
import type { MarketplaceService } from './service.js'
import {
  assetPathSchema,
  marketplaceIdSchema,
  marketplaceSubmissionSchema,
  marketplaceVersionSchema,
} from './types.js'

const BODY_LIMIT = 8 * 1024 * 1024
const submissionRate = new Map<string, { count: number; until: number }>()

/** 投稿限流：每账号每小时 10 次，防止刷爆审核队列。 */
function limitSubmission(accountId: string): void {
  const now = Date.now()
  for (const [key, entry] of submissionRate) if (entry.until <= now) submissionRate.delete(key)
  const entry = submissionRate.get(accountId) ?? { count: 0, until: now + 60 * 60_000 }
  entry.count += 1
  submissionRate.set(accountId, entry)
  if (entry.count > 10) throw new ApiError('MARKETPLACE_RATE_LIMITED', 429, true)
}

function etagMatches(header: string | string[] | undefined, etag: string): boolean {
  if (typeof header !== 'string') return false
  return header.split(',').map(value => value.trim()).includes(etag)
}

export function registerMarketplaceRoutes(
  app: FastifyInstance,
  auth: Auth,
  market: MarketplaceService,
  pool: Pool,
): void {
  /** 公开索引：用 revision 做强 ETag，未变更直接 304。 */
  app.get('/api/v1/marketplace/index', async (request, reply) => {
    const index = await market.publicIndex()
    const etag = `"${index.version}"`
    reply.header('Cache-Control', 'public, max-age=60')
    reply.header('ETag', etag)
    if (etagMatches(request.headers['if-none-match'], etag)) {
      return reply.code(304).send()
    }
    return index
  })

  /** 相对 state 轮询：命中 revision 时只回数字，不回下架正文。 */
  app.get('/api/v1/marketplace/state', async (request) => {
    const query = z.object({
      since: z.coerce.number().int().nonnegative().optional(),
    }).parse(request.query)
    return market.state(query.since)
  })

  app.get('/api/v1/marketplace/extensions/:id/:version', async (request) => {
    const params = z.object({
      id: marketplaceIdSchema,
      version: marketplaceVersionSchema,
    }).parse(request.params)
    return market.detail(params.id, params.version)
  })

  /** 资产正文只有 published 版本可读；下架后立即 404。 */
  app.get('/api/v1/marketplace/assets/:id/:version/*', async (request, reply) => {
    const params = z.object({
      id: marketplaceIdSchema,
      version: marketplaceVersionSchema,
      '*': assetPathSchema,
    }).parse(request.params)
    const asset = await market.asset(params.id, params.version, params['*'])
    const etag = `"${asset.sha256}"`
    reply.header('Content-Type', 'text/plain; charset=utf-8')
    reply.header('Cache-Control', 'public, max-age=31536000, immutable')
    reply.header('ETag', etag)
    if (etagMatches(request.headers['if-none-match'], etag)) {
      return reply.code(304).send()
    }
    return reply.send(asset.content)
  })

  /** 我的投稿：账号 Bearer，只读。 */
  app.get('/api/v1/marketplace/my-submissions', async (request) => {
    const accountId = await accountIdFromHeaders(auth, request.headers, pool)
    return { items: await market.submissionsBy(accountId) }
  })

  /** 投稿：账号 Bearer，body 带 base64 资产；渲染层拿不到 token。 */
  app.post('/api/v1/marketplace/submissions', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
    const accountId = await accountIdFromHeaders(auth, request.headers, pool)
    limitSubmission(accountId)
    const result = await market.submit(accountId, marketplaceSubmissionSchema.parse(request.body))
    return reply.code(201).send(result)
  })
}
