import type { FastifyInstance } from 'fastify'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import { accountIdFromHeaders, type Auth } from '../auth.js'
import type { AppConfig } from '../config.js'
import { ApiError } from '../errors.js'
import type { ModelService } from './service.js'
import type { AccountGatewayKeyService } from '../magpie/accountKeys.js'
import { SseUsageParser, usageFromJson } from './usage.js'

type GatewayKeys = Pick<AccountGatewayKeyService, 'secretFor' | 'invalidate'>

const chatSchema = z.object({
  // 网关前面的模型 id 可能带分组前缀（group/…、our-free-model/…），
  // 64 字符的上限会把合法请求判成 INVALID_MESSAGE。
  model: z.string().max(200).optional(),
  messages: z.array(z.unknown()).min(1).max(5000),
  stream: z.boolean().optional(),
}).passthrough()
const settingsSchema = z.object({
  defaultModelId: z.string().max(64).nullable(),
  allowPaid: z.boolean().default(false),
}).strict()
const accountRate = new Map<string, { count: number; until: number }>()

/**
 * 粗略估算 prompt tokens：中文约 1 字 1 token，英文约 4 字符 1 token。
 * 只用于预扣上限，宁高勿低；实际计费仍以 usage 为准。
 */
function estimatePromptTokens(messages: unknown[]): number {
  let chars = 0
  for (const message of messages) {
    if (typeof message === 'string') { chars += message.length; continue }
    if (typeof message !== 'object' || message === null) continue
    const content = (message as { content?: unknown }).content
    if (typeof content === 'string') chars += content.length
    else if (Array.isArray(content)) {
      for (const part of content) {
        if (typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string') {
          chars += (part as { text: string }).text.length
        }
      }
    }
  }
  return Math.max(1, Math.ceil(chars / 2))
}

function limitAccount(accountId: string): void {
  const now = Date.now()
  const entry = accountRate.get(accountId) ?? { count: 0, until: now + 60_000 }
  if (entry.until <= now) { entry.count = 0; entry.until = now + 60_000 }
  entry.count += 1
  accountRate.set(accountId, entry)
  if (entry.count > 30) throw new ApiError('MODEL_RATE_LIMITED', 429, true)
}

export function registerModelRoutes(
  app: FastifyInstance,
  auth: Auth,
  models: ModelService,
  config: AppConfig,
  pool: Pool,
  gatewayKeys?: GatewayKeys,
): void {
  app.get('/v1/models', async request => {
    const accountId = await accountIdFromHeaders(auth, request.headers, pool)
    const state = await models.state(accountId)
    return {
      object: 'list',
      data: state.items.map(model => ({ id: model.id, object: 'model', created: 0, owned_by: 'crane' })),
    }
  })

  app.get('/v1/config/models', async request => {
    const accountId = await accountIdFromHeaders(auth, request.headers, pool)
    return models.state(accountId)
  })

  app.put('/v1/config/models', async request => {
    const accountId = await accountIdFromHeaders(auth, request.headers, pool)
    const body = settingsSchema.parse(request.body)
    return models.updateSettings(accountId, body.defaultModelId, body.allowPaid)
  })

  app.get('/v1/config/models/usage', async request => {
    const accountId = await accountIdFromHeaders(auth, request.headers, pool)
    const query = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(request.query)
    return { items: await models.history(accountId, query.limit) }
  })

  // Multimodal chat bodies embed images as base64 data URLs; a handful of
  // screenshots easily passes Fastify's 1 MiB default, so give this route a
  // larger ceiling instead of rejecting long conversations with a 500.
  app.post('/v1/chat/completions', { bodyLimit: 16 * 1024 * 1024 }, async (request, reply) => {
    const accountId = await accountIdFromHeaders(auth, request.headers, pool)
    limitAccount(accountId)
    const body = chatSchema.parse(request.body)
    const maxTokens = Number((body as { max_tokens?: unknown }).max_tokens ?? 4096)
    const promptTokens = estimatePromptTokens(body.messages)
    const model = await models.resolve(accountId, body.model, Number.isFinite(maxTokens) ? maxTokens : 4096)
    // 每个账号使用自己的 Magpie gateway key，不再有共享 key。
    if (!gatewayKeys) throw new ApiError('MODEL_ROUTER_NOT_CONFIGURED', 503, true)
    const upstreamKey = await gatewayKeys.secretFor(accountId)
    const requestId = `crane_model_${randomUUID()}`
    await models.startUsage(requestId, accountId, model)
    const reserved = await models.reserveFor(requestId, accountId, model, promptTokens, Number.isFinite(maxTokens) ? maxTokens : 4096)
    const stream = body.stream === true
    const upstreamBody = {
      ...body,
      model: model.providerModel,
      ...(stream ? { stream_options: { ...(body.stream_options as object | undefined), include_usage: true } } : {}),
    }
    let upstream: Response
    const controller = new AbortController()
    request.raw.once('aborted', () => controller.abort())
    reply.raw.once('close', () => { if (!reply.raw.writableEnded) controller.abort() })
    const forward = (key: string) =>
      fetch(`${config.magpieBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          accept: stream ? 'text/event-stream' : 'application/json',
          'x-request-id': requestId,
        },
        body: JSON.stringify(upstreamBody),
        signal: controller.signal,
      })
    try {
      upstream = await forward(upstreamKey)
      // 账号 key 在 Magpie 上被删除/轮换时，重签一次再试，避免账号整体不可用。
      if (upstream.status === 401) {
        gatewayKeys.invalidate(accountId)
        upstream = await forward(await gatewayKeys.secretFor(accountId))
      }
    } catch {
      await models.failUsage(requestId, 'UPSTREAM_UNAVAILABLE')
      await models.releaseReservation(requestId, accountId, reserved)
      throw new ApiError('MODEL_UPSTREAM_UNAVAILABLE', 502, true)
    }

    if (!upstream.ok) {
      await models.failUsage(requestId, `UPSTREAM_HTTP_${upstream.status}`)
      await models.releaseReservation(requestId, accountId, reserved)
      reply.code(upstream.status)
      const contentType = upstream.headers.get('content-type')
      if (contentType) reply.header('content-type', contentType)
      return reply.send(await upstream.text())
    }

    if (!stream) {
      const text = await upstream.text()
      let json: unknown
      try {
        json = JSON.parse(text)
      } catch {
        await models.failUsage(requestId, 'UPSTREAM_INVALID_JSON')
        throw new ApiError('MODEL_UPSTREAM_INVALID_RESPONSE', 502, true)
      }
      const usage = usageFromJson(json)
      if (!usage) {
        await models.failUsage(requestId, 'MODEL_USAGE_MISSING')
        await models.releaseReservation(requestId, accountId, reserved)
      } else {
        await models.completeUsage(requestId, accountId, model, usage, reserved)
      }
      reply.header('content-type', upstream.headers.get('content-type') ?? 'application/json')
      return reply.send(text)
    }

    reply.hijack()
    reply.raw.writeHead(200, {
      'content-type': upstream.headers.get('content-type') ?? 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    const parser = new SseUsageParser()
    try {
      for await (const chunk of Readable.fromWeb(upstream.body as ReadableStream)) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        parser.push(buffer)
        if (!reply.raw.write(buffer)) await new Promise<void>(resolve => reply.raw.once('drain', resolve))
      }
      reply.raw.end()
      parser.finish()
      if (parser.usage) await models.completeUsage(requestId, accountId, model, parser.usage, reserved)
      else {
        await models.failUsage(requestId, 'MODEL_USAGE_MISSING')
        await models.releaseReservation(requestId, accountId, reserved)
        app.log.warn({ requestId, modelId: model.id }, 'model response completed without usage')
      }
    } catch {
      // 客户端中途断开时，上游已经消耗了 token。
      // 若此时直接按失败处理并全额退款，免费额度就能被"发一半就断"绕过。
      // 因此有 usage 时照常计费，只把状态标为 interrupted。
      if (parser.usage) {
        await models
          .completeUsage(requestId, accountId, model, parser.usage, reserved, 'interrupted')
          .catch(error => app.log.error({ err: error, requestId }, 'failed to settle interrupted stream'))
      } else {
        await models.failUsage(requestId, 'UPSTREAM_STREAM_ABORTED')
        await models.releaseReservation(requestId, accountId, reserved)
      }
      reply.raw.destroy()
    }
  })
}
