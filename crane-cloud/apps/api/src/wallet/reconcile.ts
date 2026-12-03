import type { Pool, PoolClient } from 'pg'

export interface ReconcileReport {
  /** 超时仍处于 running 且仍冻结的请求数。 */
  abandonedRequests: number
  /** 因超时释放的冻结总额（微元）。 */
  releasedMicros: number
  /** frozen_micros 与 reserved_micros 之和不一致的账号数。 */
  driftedAccounts: number
  /** 修正的冻结差额（微元，正数表示下调）。 */
  correctedMicros: number
  /** 明细，便于审计与排查。 */
  accounts: Array<{ accountId: string; frozenBefore: number; frozenAfter: number }>
}

const LOCK_KEY = 0x6372616e // 'cran'，避免与其他 advisory lock 冲突

/**
 * 计费对账。
 *
 * 不变式：`account_wallet.frozen_micros` 必须等于该账号所有
 * `model_usage.reserved_micros` 之和。
 *
 * 两道修复：
 * 1. 超过 staleAfterMs 仍是 running 的请求，视为进程崩溃遗留，释放冻结并标记失败；
 * 2. 冻结总额与不变式不符时，以逐请求的 reserved_micros 为准回写。
 *
 * 幂等：重复执行不会重复释放或重复扣减。
 */
export class BillingReconciler {
  constructor(private readonly pool: Pool, private readonly advisoryLock = true) {}

  async run(options: { staleAfterMs?: number; dryRun?: boolean } = {}): Promise<ReconcileReport> {
    const staleAfterMs = Math.max(60_000, options.staleAfterMs ?? 10 * 60_000)
    const dryRun = options.dryRun ?? false
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      // 单实例串行；多实例时第二个实例会直接跳过而不是并发修改。
      // pg-mem 不实现 advisory lock，测试里用构造参数关掉。
      if (this.advisoryLock) {
        const locked = await client.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK_KEY])
        if (!locked.rows[0]?.ok) {
          await client.query('ROLLBACK')
          return { abandonedRequests: 0, releasedMicros: 0, driftedAccounts: 0, correctedMicros: 0, accounts: [] }
        }
      }
      const report = await this.reconcile(client, staleAfterMs, dryRun)
      await client.query(dryRun ? 'ROLLBACK' : 'COMMIT')
      return report
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  private async reconcile(client: PoolClient, staleAfterMs: number, dryRun: boolean): Promise<ReconcileReport> {
    const staleBefore = new Date(Date.now() - staleAfterMs).toISOString()

    // 1. 找出卡住的请求。这里只选有冻结额的，避免误伤免费模型。
    const abandoned = await client.query<{ request_id: string; account_id: string; reserved_micros: string }>(
      `SELECT request_id,account_id,reserved_micros FROM model_usage
       WHERE status='running' AND reserved_micros > 0 AND created_at < $1::timestamptz
       ORDER BY created_at LIMIT 500`,
      [staleBefore],
    )

    let releasedMicros = 0
    const touchedAccounts = new Set<string>()
    for (const row of abandoned.rows) {
      const reserved = Number(row.reserved_micros)
      releasedMicros += reserved
      touchedAccounts.add(row.account_id)
      if (dryRun) continue
      await client.query(
        `UPDATE account_wallet SET frozen_micros=GREATEST(0,frozen_micros-$2),updated_at=now() WHERE account_id=$1`,
        [row.account_id, reserved],
      )
      await client.query(
        `UPDATE model_usage SET status='failed',error_code='ABANDONED_TIMEOUT',reserved_micros=0,completed_at=now()
         WHERE request_id=$1 AND status='running'`,
        [row.request_id],
      )
    }

    // 2. 按不变式修正冻结总额。
    // pg-mem 不支持带别名关联的 EXISTS，这里用两次独立查询再合并。
    const wallets = await client.query<{ account_id: string; frozen_micros: string }>(
      'SELECT account_id,frozen_micros FROM account_wallet WHERE frozen_micros > 0',
    )
    const reserved = await client.query<{ account_id: string; expected: string }>(
      `SELECT account_id,SUM(reserved_micros) AS expected FROM model_usage
       WHERE reserved_micros > 0 GROUP BY account_id`,
    )
    const expectedByAccount = new Map(reserved.rows.map(row => [row.account_id, Number(row.expected)]))
    const accountIds = new Set<string>([...wallets.rows.map(row => row.account_id), ...expectedByAccount.keys()])
    const frozenByAccount = new Map(wallets.rows.map(row => [row.account_id, Number(row.frozen_micros)]))

    let driftedAccounts = 0
    let correctedMicros = 0
    const accounts: ReconcileReport['accounts'] = []
    for (const accountId of accountIds) {
      const frozenBefore = frozenByAccount.get(accountId) ?? 0
      const expected = expectedByAccount.get(accountId) ?? 0
      if (frozenBefore === expected) continue
      driftedAccounts += 1
      correctedMicros += frozenBefore - expected
      accounts.push({ accountId, frozenBefore, frozenAfter: expected })
      if (dryRun) continue
      await client.query('UPDATE account_wallet SET frozen_micros=$2,updated_at=now() WHERE account_id=$1', [accountId, expected])
    }

    return {
      abandonedRequests: abandoned.rowCount ?? 0,
      releasedMicros,
      driftedAccounts,
      correctedMicros,
      accounts: accounts.slice(0, 100),
    }
  }
}
