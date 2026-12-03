import { createHash, createHmac, randomBytes } from 'node:crypto'

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')
export const newSecret = (): string => randomBytes(32).toString('base64url')

/**
 * Stable id for one account-owned authorization edge (host ⇄ client).
 *
 * Deliberately a plain deterministic join rather than a hash: the SQL backfill
 * in `003_membership_id.sql` must be able to produce byte-identical values, and
 * the id is only ever shown back to the same account's own devices.
 */
export function membershipId(accountId: string, hostDeviceId: string, clientDeviceId: string): string {
  return `m_${accountId}_${hostDeviceId}_${clientDeviceId}`
}

export function successorPair(previousRefreshToken: string, nonce: string, deviceId: string) {
  const derive = (kind: 'access' | 'refresh') => createHmac('sha256', previousRefreshToken)
    .update(JSON.stringify(['crane-remote/refresh/v1', deviceId, nonce, kind]))
    .digest('base64url')
  return { accessToken: derive('access'), refreshToken: derive('refresh') }
}
