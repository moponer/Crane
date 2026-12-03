import { readFile, readdir } from 'node:fs/promises'
import { Pool } from 'pg'
import { loadConfig } from '../config.js'

/** 迁移文件的版本号：`006_allow_paid_default.sql` → `006_allow_paid_default`。 */
function versionOf(file: string): string {
  return file.replace(/\.sql$/, '')
}

/**
 * 应用尚未执行过的迁移。
 *
 * 早期实现每次都重跑全部 SQL，靠"每个文件自己幂等"保证安全。那是约定而不是机制：
 * 只要有人写一个不幂等的迁移（比如 `ALTER COLUMN SET NOT NULL`、无条件 `UPDATE`），
 * 第二次启动就会失败或改坏数据。
 *
 * 现在按 `schema_migrations` 里的版本记录跳过已应用的迁移。同时保留
 * advisory lock，避免多实例同时启动时互相干扰。
 *
 * 老库兼容：`schema_migrations` 由 `001_remote.sql` 创建，而生产库早已记录了
 * 001–006，所以升级后这些会被正确跳过，不会重复执行。
 */
export async function migrate(pool: Pool): Promise<void> {
  await pool.query('SELECT pg_advisory_lock(72474341)')
  try {
    const directory = new URL('./', import.meta.url)
    const files = (await readdir(directory)).filter(name => /^\d+_.*\.sql$/.test(name)).sort()

    // 001 里才建 schema_migrations，所以第一个文件永远要跑。
    const applied = await appliedVersions(pool)
    for (const file of files) {
      if (applied.has(versionOf(file))) continue
      await pool.query(await readFile(new URL(file, directory), 'utf8'))
    }
  } finally {
    await pool.query('SELECT pg_advisory_unlock(72474341)')
  }
}

/**
 * 读取已应用的版本。
 *
 * 表还不存在（全新库）时返回空集合，让 001 有机会建表。
 * 注意：真实 PostgreSQL 抛 `42P01`，而 pg-mem 不带 `code`，
 * 所以两种判定都要认。
 */
async function appliedVersions(pool: Pool): Promise<Set<string>> {
  try {
    const result = await pool.query<{ version: string }>('SELECT version FROM schema_migrations')
    return new Set(result.rows.map(row => row.version))
  } catch (error) {
    const code = (error as { code?: string }).code
    const message = String((error as { message?: string }).message ?? '')
    const missingTable = code === '42P01' || /does not exist|not found/i.test(message)
    if (missingTable) return new Set()
    throw error
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('migrate.ts')) {
  const config = loadConfig()
  const pool = new Pool({ connectionString: config.databaseUrl })
  try {
    await migrate(pool)
    console.log('Crane Remote migrations applied.')
  } finally {
    await pool.end()
  }
}
