import { readFile } from 'node:fs/promises'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import { migrate } from './migrate.js'

/**
 * pg-mem 支持 advisory lock 吗？不支持。
 * 所以这里给 pool.query 打个补丁，把 `pg_advisory_lock/unlock` 变成空操作，
 * 其余语句照常执行。这样能在内存库里验证迁移门控本身。
 */
async function makePool() {
  const db = newDb()
  // "user" 表由 Better Auth 创建；005 的 ALTER 需要它先存在。
  db.public.none('CREATE TABLE "user" (id TEXT PRIMARY KEY,email TEXT,name TEXT,"createdAt" TEXT)')
  const Pool = db.adapters.createPg().Pool
  const pool = new Pool()
  const original = pool.query.bind(pool)
  pool.query = (async (text: unknown, values?: unknown) => {
    const sql = typeof text === 'string' ? text : String(text)
    if (/pg_advisory_(lock|unlock)/i.test(sql)) return { rows: [], rowCount: 0 }
    return original(text as never, values as never)
  }) as typeof pool.query
  return { db, pool }
}

describe('migrate', () => {
  it('applies every migration on a fresh database', async () => {
    const { pool } = await makePool()
    await migrate(pool)

    const versions = await pool.query<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version')
    expect(versions.rows.map(row => row.version)).toEqual([
      '001_remote',
      '002_models',
      '003_membership_id',
      '004_wallet',
      '005_admin_audit',
      '006_allow_paid_default',
      '007_account_gateway_keys',
      '008_marketplace',
      '009_model_health',
    ])
    await pool.end()
  })

  it('skips migrations that are already recorded', async () => {
    const { pool } = await makePool()
    await migrate(pool)

    // 插入一行 allow_paid=false，然后删掉 006 的版本记录。
    // 若门控生效，重跑会执行 006 的 UPDATE，把该行改回 true；
    // 若门控失效且 006 已被记录，则保持 false。
    await pool.query("INSERT INTO account_model_settings(account_id,allow_paid) VALUES('probe-account',FALSE)")
    await pool.query("DELETE FROM schema_migrations WHERE version='006_allow_paid_default'")

    // 第一次重跑：006 未记录 → 应执行 → probe-account 变 true。
    await migrate(pool)
    const afterApply = await pool.query<{ allow_paid: boolean }>(
      "SELECT allow_paid FROM account_model_settings WHERE account_id='probe-account'",
    )
    expect(afterApply.rows[0]?.allow_paid).toBe(true)

    // 再插一行 false，此时 006 已记录 → 应跳过 → 保持 false。
    await pool.query("UPDATE account_model_settings SET allow_paid=FALSE WHERE account_id='probe-account'")
    await migrate(pool)
    const afterSkip = await pool.query<{ allow_paid: boolean }>(
      "SELECT allow_paid FROM account_model_settings WHERE account_id='probe-account'",
    )
    expect(afterSkip.rows[0]?.allow_paid).toBe(false)

    await pool.end()
  })

  it('is safe to run repeatedly once every version is recorded', async () => {
    // 门控的价值：全部记录后再跑一次不应重复执行任何 SQL。
    // （"清空 schema_migrations 后仍能全量重跑"依赖真实 PostgreSQL 的
    //  `CREATE TABLE IF NOT EXISTS` 语义，pg-mem 对重复建表带主键不支持，
    //   所以这里只验证门控路径。）
    const { pool } = await makePool()
    await migrate(pool)
    await expect(migrate(pool)).resolves.toBeUndefined()
    await expect(migrate(pool)).resolves.toBeUndefined()

    const count = await pool.query<{ count: string }>('SELECT COUNT(*) AS count FROM schema_migrations')
    expect(Number(count.rows[0]?.count)).toBe(9)
    await pool.end()
  })
})
