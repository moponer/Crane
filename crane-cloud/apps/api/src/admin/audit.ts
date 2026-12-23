import type { Pool } from 'pg'

export type AuditAction =
  | 'user.suspend'
  | 'user.restore'
  | 'user.topup'
  | 'user.quota'
  | 'user.password_reset'
  | 'device.revoke'
  | 'marketplace.publish'
  | 'marketplace.reject'
  | 'marketplace.takedown'
  | 'marketplace.restore'
  | 'model.probe'
  | 'model.auto_disable'

export interface AuditEntry {
  operator: string
  action: AuditAction
  targetAccount?: string | undefined
  targetDevice?: string | undefined
  detail?: Record<string, unknown> | undefined
  ip?: string | undefined
}

/**
 * 管理员操作审计。只追加，不提供修改或删除接口。
 *
 * 写失败不能影响主操作，但必须留在日志里，否则运维会以为没发生。
 */
export class AuditLog {
  constructor(private readonly pool: Pool) {}

  async record(entry: AuditEntry, onError?: (error: unknown) => void): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO admin_audit(operator,action,target_account,target_device,detail,ip)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [
          entry.operator,
          entry.action,
          entry.targetAccount ?? null,
          entry.targetDevice ?? null,
          entry.detail ? JSON.stringify(entry.detail) : null,
          entry.ip ?? null,
        ],
      )
    } catch (error) {
      onError?.(error)
    }
  }

  async list(options: { limit?: number | undefined; account?: string | undefined; before?: string | undefined } = {}): Promise<Array<{
    id: string
    operator: string
    action: string
    targetAccount: string | null
    targetDevice: string | null
    detail: unknown
    ip: string | null
    createdAt: string
  }>> {
    const limit = Math.min(200, Math.max(1, options.limit ?? 50))
    const filters: string[] = []
    const values: unknown[] = []
    if (options.account) { values.push(options.account); filters.push(`target_account=$${values.length}`) }
    if (options.before) { values.push(options.before); filters.push(`id < $${values.length}`) }
    values.push(limit)
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : ''
    const result = await this.pool.query(
      `SELECT id,operator,action,target_account,target_device,detail,ip,created_at FROM admin_audit
       ${where} ORDER BY id DESC LIMIT $${values.length}`,
      values,
    )
    return result.rows.map(row => ({
      id: String(row.id),
      operator: row.operator,
      action: row.action,
      targetAccount: row.target_account,
      targetDevice: row.target_device,
      detail: row.detail,
      ip: row.ip,
      createdAt: new Date(row.created_at).toISOString(),
    }))
  }
}
