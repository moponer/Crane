import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requireAdminSession } from '../admin/auth.js'
import type { AppConfig } from '../config.js'
import type { BillingReconciler } from './reconcile.js'

/**
 * 对账运维接口。
 *
 * 手动触发用于排障；定时触发在 main.ts 里跑，不依赖 HTTP。
 * `dryRun` 只报告不修改，适合上线前先看一眼。
 */
export function registerReconcileRoutes(app: FastifyInstance, config: AppConfig, reconciler: BillingReconciler): void {
  app.post('/v1/admin/billing/reconcile', async request => {
    requireAdminSession(request, config)
    const body = z.object({
      dryRun: z.boolean().default(false),
      staleMinutes: z.coerce.number().int().min(1).max(1440).default(10),
    }).strict().parse(request.body ?? {})
    const report = await reconciler.run({ staleAfterMs: body.staleMinutes * 60_000, dryRun: body.dryRun })
    app.log.info({ report, dryRun: body.dryRun }, 'billing reconcile finished')
    return report
  })
}
