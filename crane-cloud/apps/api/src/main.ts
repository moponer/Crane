import 'dotenv/config'
import { Pool } from 'pg'
import { loadConfig } from './config.js'
import { migrate } from './db/migrate.js'
import { createCloudApp } from './app.js'
import { BillingReconciler } from './wallet/reconcile.js'

const RECONCILE_INTERVAL_MS = 10 * 60_000

async function main(): Promise<void> {
  const config = loadConfig()
  const pool = new Pool({ connectionString: config.databaseUrl, max: 20 })
  await migrate(pool)
  const cloud = await createCloudApp(pool, config)
  await cloud.fastify.listen({ host: config.host, port: config.port })

  // 定时对账：进程崩溃遗留的冻结必须自动释放，否则用户余额会被永久占用。
  const reconciler = new BillingReconciler(pool)
  const timer = setInterval(() => {
    void reconciler.run()
      .then(report => {
        if (report.abandonedRequests || report.driftedAccounts) {
          cloud.fastify.log.warn({ report }, 'billing reconcile corrected drift')
        }
      })
      .catch(error => cloud.fastify.log.error({ err: error }, 'billing reconcile failed'))
  }, RECONCILE_INTERVAL_MS)
  timer.unref()

  // 定时模型健康探测：连续失败的模型会自动下架（enabled=false），不再下发给账号。
  let healthTimer: NodeJS.Timeout | undefined
  if (config.modelHealthProbeIntervalMs > 0 && config.magpieBaseUrl) {
    healthTimer = setInterval(() => {
      void cloud.healthProbe
        .run()
        .then(result => {
          if (result.autoDisabled.length > 0) {
            cloud.fastify.log.warn({ result }, 'model health probe auto-disabled models')
          }
        })
        .catch(error => cloud.fastify.log.error({ err: error }, 'model health probe failed'))
    }, config.modelHealthProbeIntervalMs)
    healthTimer.unref()
  }

  const stop = async (signal: NodeJS.Signals) => {
    cloud.fastify.log.info({ signal }, 'crane cloud stopping')
    clearInterval(timer)
    if (healthTimer) clearInterval(healthTimer)
    try {
      await cloud.close()
    } finally {
      await pool.end()
      process.exit(0)
    }
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

main().catch(error => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error)
  process.exitCode = 1
})
