import type { Pool, PoolClient } from 'pg'
import { ApiError } from '../errors.js'

export type LedgerKind = 'topup' | 'charge' | 'refund' | 'grant' | 'adjust'

export interface WalletSnapshot {
  balanceMicros: number
  frozenMicros: number
  availableMicros: number
  currency: 'CNY'
}

export interface LedgerEntry {
  id: string
  kind: LedgerKind
  amountMicros: number
  balanceAfter: number
  requestId: string | null
  operator: string | null
  note: string | null
  createdAt: string
}

/** 1 元 = 1_000_000 微元，与模型计费的 micros 单位一致。 */
export const MICROS_PER_YUAN = 1_000_000

export class WalletService {
  constructor(private readonly pool: Pool) {}

  private async withTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const value = await run(client)
      await client.query('COMMIT')
      return value
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async snapshot(accountId: string): Promise<WalletSnapshot> {
    const result = await this.pool.query('SELECT balance_micros,frozen_micros FROM account_wallet WHERE account_id=$1', [accountId])
    const balance = Number(result.rows[0]?.balance_micros ?? 0)
    const frozen = Number(result.rows[0]?.frozen_micros ?? 0)
    return {
      balanceMicros: balance,
      frozenMicros: frozen,
      availableMicros: Math.max(0, balance - frozen),
      currency: 'CNY',
    }
  }

  /**
   * 预扣：把可用余额转入冻结。余额不足直接抛 402，绝不透支。
   * 返回实际冻结金额；调用方必须在成功时 settle、失败时 release。
   */
  async reserve(accountId: string, requestId: string, amountMicros: number): Promise<number> {
    if (amountMicros <= 0) return 0
    return this.withTransaction(async client => {
      const row = await client.query(
        `SELECT balance_micros,frozen_micros FROM account_wallet WHERE account_id=$1 FOR UPDATE`,
        [accountId],
      )
      const balance = Number(row.rows[0]?.balance_micros ?? 0)
      const frozen = Number(row.rows[0]?.frozen_micros ?? 0)
      const available = balance - frozen
      if (available < amountMicros) {
        throw new ApiError('INSUFFICIENT_BALANCE', 402, false, {
          requiredMicros: amountMicros,
          balanceMicros: balance,
          availableMicros: Math.max(0, available),
        })
      }
      await client.query('UPDATE account_wallet SET frozen_micros=frozen_micros+$2,updated_at=now() WHERE account_id=$1', [accountId, amountMicros])
      await client.query('UPDATE model_usage SET reserved_micros=$2 WHERE request_id=$1', [requestId, amountMicros])
      return amountMicros
    })
  }

  /** 结算：从冻结中扣除实际成本，多冻结的部分退回可用余额。 */
  async settle(accountId: string, requestId: string, reservedMicros: number, actualMicros: number, modelId: string): Promise<void> {
    await this.withTransaction(client =>
      this.settleInTransaction(client, accountId, requestId, reservedMicros, actualMicros, modelId))
  }

  /**
   * 在调用方已有的事务里结算。
   *
   * 供 `ModelService.completeUsage` 使用：用量落库与扣款必须原子，
   * 否则两步之间崩溃会漏扣。
   */
  async settleInTransaction(
    client: PoolClient,
    accountId: string,
    requestId: string,
    reservedMicros: number,
    actualMicros: number,
    modelId: string,
  ): Promise<void> {
    const row = await client.query('SELECT balance_micros FROM account_wallet WHERE account_id=$1 FOR UPDATE', [accountId])
    const balance = Number(row.rows[0]?.balance_micros ?? 0)
    // 实际成本可能略高于预估，但绝不能把余额扣成负数。
    const charge = Math.max(0, Math.min(actualMicros, balance))
    const nextBalance = balance - charge
    await client.query(
      `UPDATE account_wallet SET balance_micros=$2,frozen_micros=GREATEST(0,frozen_micros-$3),updated_at=now() WHERE account_id=$1`,
      [accountId, nextBalance, reservedMicros],
    )
    if (charge > 0) {
      await client.query(
        `INSERT INTO wallet_ledger(account_id,kind,amount_micros,balance_after,request_id,note)
         VALUES($1,'charge',$2,$3,$4,$5)`,
        [accountId, -charge, nextBalance, requestId, modelId],
      )
    }
    await client.query('UPDATE model_usage SET reserved_micros=0,cost_micros=$2 WHERE request_id=$1', [requestId, charge])
  }

  /** 失败释放：解冻，不扣费。 */
  async release(accountId: string, requestId: string, reservedMicros: number): Promise<void> {
    if (reservedMicros <= 0) {
      await this.pool.query('UPDATE model_usage SET reserved_micros=0 WHERE request_id=$1', [requestId])
      return
    }
    await this.withTransaction(async client => {
      await client.query(
        'UPDATE account_wallet SET frozen_micros=GREATEST(0,frozen_micros-$2),updated_at=now() WHERE account_id=$1',
        [accountId, reservedMicros],
      )
      await client.query('UPDATE model_usage SET reserved_micros=0 WHERE request_id=$1', [requestId])
    })
  }

  /** 管理员充值：写 topup 账本并增加余额。幂等键重复时返回已有结果。 */
  async topUp(accountId: string, amountMicros: number, operator: string, note?: string, idempotencyKey?: string): Promise<WalletSnapshot> {
    if (!Number.isSafeInteger(amountMicros) || amountMicros <= 0) throw new ApiError('INVALID_AMOUNT', 400)
    return this.withTransaction(async client => {
      if (idempotencyKey) {
        const existing = await client.query('SELECT balance_after FROM wallet_ledger WHERE account_id=$1 AND idempotency_key=$2', [accountId, idempotencyKey])
        if (existing.rowCount) return this.snapshot(accountId)
      }
      await client.query(
        `INSERT INTO account_wallet(account_id,balance_micros) VALUES($1,$2)
         ON CONFLICT(account_id) DO UPDATE SET balance_micros=account_wallet.balance_micros+EXCLUDED.balance_micros,updated_at=now()`,
        [accountId, amountMicros],
      )
      const row = await client.query('SELECT balance_micros FROM account_wallet WHERE account_id=$1', [accountId])
      const balanceAfter = Number(row.rows[0].balance_micros)
      await client.query(
        `INSERT INTO wallet_ledger(account_id,kind,amount_micros,balance_after,operator,note,idempotency_key)
         VALUES($1,'topup',$2,$3,$4,$5,$6)`,
        [accountId, amountMicros, balanceAfter, operator, note ?? null, idempotencyKey ?? null],
      )
      return {
        balanceMicros: balanceAfter,
        frozenMicros: 0,
        availableMicros: balanceAfter,
        currency: 'CNY' as const,
      }
    })
  }

  /** 管理员调整（可为负）：用于纠错与扣回，不允许把余额改成负数。 */
  async adjust(accountId: string, amountMicros: number, operator: string, note: string): Promise<WalletSnapshot> {
    if (!Number.isSafeInteger(amountMicros) || amountMicros === 0) throw new ApiError('INVALID_AMOUNT', 400)
    return this.withTransaction(async client => {
      const row = await client.query('SELECT balance_micros FROM account_wallet WHERE account_id=$1 FOR UPDATE', [accountId])
      const balance = Number(row.rows[0]?.balance_micros ?? 0)
      const next = balance + amountMicros
      if (next < 0) throw new ApiError('INSUFFICIENT_BALANCE', 402)
      await client.query(
        `INSERT INTO account_wallet(account_id,balance_micros) VALUES($1,$2)
         ON CONFLICT(account_id) DO UPDATE SET balance_micros=$2,updated_at=now()`,
        [accountId, next],
      )
      await client.query(
        `INSERT INTO wallet_ledger(account_id,kind,amount_micros,balance_after,operator,note)
         VALUES($1,'adjust',$2,$3,$4,$5)`,
        [accountId, amountMicros, next, operator, note],
      )
      return { balanceMicros: next, frozenMicros: 0, availableMicros: next, currency: 'CNY' as const }
    })
  }

  async ledger(accountId: string, limit = 50, before?: string): Promise<LedgerEntry[]> {
    const capped = Math.min(200, Math.max(1, limit))
    const result = before
      ? await this.pool.query(
        `SELECT id,kind,amount_micros,balance_after,request_id,operator,note,created_at FROM wallet_ledger
         WHERE account_id=$1 AND id < $2 ORDER BY id DESC LIMIT $3`,
        [accountId, before, capped],
      )
      : await this.pool.query(
        `SELECT id,kind,amount_micros,balance_after,request_id,operator,note,created_at FROM wallet_ledger
         WHERE account_id=$1 ORDER BY id DESC LIMIT $2`,
        [accountId, capped],
      )
    return result.rows.map(row => ({
      id: String(row.id),
      kind: row.kind as LedgerKind,
      amountMicros: Number(row.amount_micros),
      balanceAfter: Number(row.balance_after),
      requestId: row.request_id ?? null,
      operator: row.operator ?? null,
      note: row.note ?? null,
      createdAt: new Date(row.created_at).toISOString(),
    }))
  }
}
