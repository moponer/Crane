import { readFile } from 'node:fs/promises'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import { BillingReconciler } from './reconcile.js'
import { WalletService } from './service.js'
import { testConfig } from '../test/helpers.js'

async function setup() {
  const db = newDb()
  db.public.none(`CREATE TABLE "user" (id TEXT PRIMARY KEY,email TEXT,name TEXT,"createdAt" TEXT)`)
  for (const file of ['001_remote.sql', '002_models.sql', '004_wallet.sql']) {
    db.public.none(await readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'))
  }
  const pool = new (db.adapters.createPg().Pool)()
  await pool.query(`INSERT INTO "user"(id,email,name) VALUES('account-a','a@test','A')`)
  return { pool, wallet: new WalletService(pool), reconciler: new BillingReconciler(pool, false) }
}

/** 模拟 reserve 之后进程崩溃：写入一条 running 且仍有冻结的 usage。 */
async function seedAbandoned(pool: Awaited<ReturnType<typeof setup>>['pool'], requestId: string, amount: number, ageMinutes: number) {
  await pool.query(
    `INSERT INTO model_usage(request_id,account_id,model_id,upstream_model,status,reserved_micros,created_at)
     VALUES($1,'account-a','paid-test','upstream','running',$2, now() - ($3 || ' minutes')::interval)`,
    [requestId, amount, String(ageMinutes)],
  )
  await pool.query('UPDATE account_wallet SET frozen_micros=frozen_micros+$2 WHERE account_id=$1', ['account-a', amount])
}

describe('BillingReconciler', () => {
  it('releases frozen money left behind by a crashed request', async () => {
    const { pool, wallet, reconciler } = await setup()
    await wallet.topUp('account-a', 10_000, 'admin')
    await seedAbandoned(pool, 'crashed-1', 3_000, 30)

    expect((await wallet.snapshot('account-a')).frozenMicros).toBe(3_000)
    const report = await reconciler.run({ staleAfterMs: 10 * 60_000 })
    expect(report.abandonedRequests).toBe(1)
    expect(report.releasedMicros).toBe(3_000)

    const snapshot = await wallet.snapshot('account-a')
    expect(snapshot.frozenMicros).toBe(0)
    // 释放冻结不能改余额：钱还在账上，只是不再被占用。
    expect(snapshot.balanceMicros).toBe(10_000)
    const usage = await pool.query(`SELECT status,error_code,reserved_micros FROM model_usage WHERE request_id='crashed-1'`)
    expect(usage.rows[0].status).toBe('failed')
    expect(usage.rows[0].error_code).toBe('ABANDONED_TIMEOUT')
    expect(Number(usage.rows[0].reserved_micros)).toBe(0)
    await pool.end()
  })

  it('leaves a fresh in-flight request alone', async () => {
    const { pool, wallet, reconciler } = await setup()
    await wallet.topUp('account-a', 10_000, 'admin')
    await seedAbandoned(pool, 'in-flight', 2_000, 1)

    const report = await reconciler.run({ staleAfterMs: 10 * 60_000 })
    expect(report.abandonedRequests).toBe(0)
    expect((await wallet.snapshot('account-a')).frozenMicros).toBe(2_000)
    await pool.end()
  })

  it('is idempotent across repeated runs', async () => {
    const { pool, wallet, reconciler } = await setup()
    await wallet.topUp('account-a', 10_000, 'admin')
    await seedAbandoned(pool, 'crashed-2', 4_000, 30)

    const first = await reconciler.run()
    expect(first.releasedMicros).toBe(4_000)
    const second = await reconciler.run()
    expect(second.abandonedRequests).toBe(0)
    expect(second.releasedMicros).toBe(0)
    expect((await wallet.snapshot('account-a')).frozenMicros).toBe(0)
    await pool.end()
  })

  it('corrects frozen total that drifted from the invariant', async () => {
    const { pool, wallet, reconciler } = await setup()
    await wallet.topUp('account-a', 10_000, 'admin')
    // 没有任何 running 请求，但冻结被错误地写成了 500。
    await pool.query('UPDATE account_wallet SET frozen_micros=500 WHERE account_id=$1', ['account-a'])

    const report = await reconciler.run()
    expect(report.driftedAccounts).toBe(1)
    expect(report.correctedMicros).toBe(500)
    expect((await wallet.snapshot('account-a')).frozenMicros).toBe(0)
    await pool.end()
  })

  it('reports without mutating on a dry run', async () => {
    const { pool, wallet, reconciler } = await setup()
    await wallet.topUp('account-a', 10_000, 'admin')
    await seedAbandoned(pool, 'crashed-3', 1_500, 30)

    const report = await reconciler.run({ dryRun: true })
    expect(report.abandonedRequests).toBe(1)
    expect((await wallet.snapshot('account-a')).frozenMicros).toBe(1_500)
    const usage = await pool.query(`SELECT status FROM model_usage WHERE request_id='crashed-3'`)
    expect(usage.rows[0].status).toBe('running')
    await pool.end()
  })
})
