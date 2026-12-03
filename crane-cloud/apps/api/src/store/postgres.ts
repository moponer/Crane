import type { Pool, PoolClient } from 'pg'
import { accountDeviceDescriptorSchema, type AccountDeviceDescriptor, type DeviceTokenPair } from '@dsh-remote/protocol'
import { ApiError } from '../errors.js'
import { hashToken, newSecret, successorPair, membershipId as makeMembershipId } from '../security.js'
import type { AppConfig } from '../config.js'
import type { DeviceRecord, RemoteStore } from './types.js'

type Row = Record<string, any>

function deviceFromRow(row: Row): DeviceRecord {
  return {
    descriptor: accountDeviceDescriptorSchema.parse(row.descriptor),
    ownerAccount: row.owner_account,
    revoked: row.revoked_at !== null,
    lastSeenAt: Number(row.last_seen_at),
    ...(row.membership_id ? { membershipId: row.membership_id } : {}),
  }
}

function activeDevice(row: Row | undefined): DeviceRecord {
  if (!row) throw new ApiError('DEVICE_NOT_FOUND', 404)
  const device = deviceFromRow(row)
  if (device.revoked) throw new ApiError('DEVICE_REVOKED', 403)
  return device
}

export class PostgresRemoteStore implements RemoteStore {
  onInvalidate: (deviceId: string) => void = () => {}

  constructor(private readonly pool: Pool, private readonly config: AppConfig, private readonly advisoryLocks = true) {}

  private async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await run(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  private issueInitial(deviceId: string): { pair: DeviceTokenPair; values: Row } {
    const accessToken = newSecret()
    const refreshToken = newSecret()
    const accessTokenExpiresAt = Date.now() + this.config.accessTokenTtlMs
    const refreshTokenExpiresAt = Date.now() + this.config.refreshTokenTtlMs
    return {
      pair: { accessToken, refreshToken, accessTokenExpiresAt, refreshTokenExpiresAt },
      values: {
        accessHash: hashToken(accessToken), accessTokenExpiresAt,
        refreshHash: hashToken(refreshToken), refreshTokenExpiresAt,
      },
    }
  }

  async register(accountId: string, descriptor: AccountDeviceDescriptor): Promise<DeviceTokenPair> {
    const parsed = accountDeviceDescriptorSchema.parse(descriptor)
    return this.transaction(async client => {
      // Serializes registration per account so membership creation sees every existing opposite role.
      if (this.advisoryLocks) await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [accountId])
      const previous = await client.query('SELECT * FROM remote_devices WHERE device_id=$1 FOR UPDATE', [parsed.deviceId])
      const old = previous.rows[0] ? activeDevice(previous.rows[0]) : undefined
      if (old) {
        if (old.ownerAccount !== accountId || old.descriptor.identityKey !== parsed.identityKey || old.descriptor.role !== parsed.role) {
          throw new ApiError('PEER_IDENTITY_MISMATCH', 409)
        }
      }
      await client.query(`INSERT INTO remote_devices(device_id,owner_account,descriptor)
        VALUES($1,$2,$3)
        ON CONFLICT(device_id) DO UPDATE SET descriptor=EXCLUDED.descriptor,updated_at=now()`, [parsed.deviceId, accountId, parsed])
      await client.query('DELETE FROM remote_credentials WHERE device_id=$1', [parsed.deviceId])
      const issued = this.issueInitial(parsed.deviceId)
      await client.query(`INSERT INTO remote_credentials(device_id,access_hash,access_expires_at,refresh_hash,refresh_expires_at)
        VALUES($1,$2,$3,$4,$5)`, [parsed.deviceId, issued.values.accessHash, issued.values.accessTokenExpiresAt,
        issued.values.refreshHash, issued.values.refreshTokenExpiresAt])

      const opposite = await client.query(`SELECT device_id,descriptor FROM remote_devices
        WHERE owner_account=$1 AND device_id<>$2 AND revoked_at IS NULL`, [accountId, parsed.deviceId])
      for (const row of opposite.rows) {
        const other = accountDeviceDescriptorSchema.parse(row.descriptor)
        if (other.role === parsed.role) continue
        const host = parsed.role === 'host' ? parsed.deviceId : other.deviceId
        const remoteClient = parsed.role === 'client' ? parsed.deviceId : other.deviceId
        await client.query(`INSERT INTO remote_memberships(account_id,host_device_id,client_device_id,membership_id)
          VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [accountId, host, remoteClient, makeMembershipId(accountId, host, remoteClient)])
      }
      return issued.pair
    })
  }

  async authenticate(accessToken: string): Promise<DeviceRecord> {
    const result = await this.pool.query(`SELECT d.*,c.access_expires_at FROM remote_credentials c
      JOIN remote_devices d ON d.device_id=c.device_id WHERE c.access_hash=$1`, [hashToken(accessToken)])
    const row = result.rows[0]
    if (!row) throw new ApiError('AUTH_INVALID', 401)
    if (Number(row.access_expires_at) <= Date.now()) throw new ApiError('TOKEN_EXPIRED', 401)
    return activeDevice(row)
  }

  async refresh(deviceId: string, refreshToken: string): Promise<DeviceTokenPair> {
    return this.transaction(async client => {
      const device = activeDevice((await client.query('SELECT * FROM remote_devices WHERE device_id=$1 FOR UPDATE', [deviceId])).rows[0])
      const result = await client.query('SELECT * FROM remote_credentials WHERE device_id=$1 FOR UPDATE', [deviceId])
      const row = result.rows[0]
      if (!row) throw new ApiError('AUTH_INVALID', 401)
      const presentedHash = hashToken(refreshToken)
      const isCurrent = presentedHash === row.refresh_hash
      const isRecovery = presentedHash === row.recovery_refresh_hash
      if (!isCurrent && !isRecovery) throw new ApiError('AUTH_INVALID', 401)
      if (isCurrent && Number(row.refresh_expires_at) <= Date.now()) throw new ApiError('TOKEN_EXPIRED', 401)
      if (isRecovery && Number(row.recovery_refresh_expires_at) <= Date.now()) throw new ApiError('TOKEN_EXPIRED', 401)

      const nonce = isRecovery ? row.recovery_nonce : newSecret()
      if (!nonce) throw new ApiError('INTERNAL_ERROR', 503, true)
      const pair = successorPair(refreshToken, nonce, deviceId)
      const accessHash = hashToken(pair.accessToken)
      const nextRefreshHash = hashToken(pair.refreshToken)

      if (isRecovery) {
        if (row.refresh_hash !== nextRefreshHash || row.access_hash !== accessHash) {
          throw new ApiError('INTERNAL_ERROR', 503, true)
        }
        return {
          ...pair,
          accessTokenExpiresAt: Number(row.recovery_access_expires_at),
          refreshTokenExpiresAt: Number(row.recovery_refresh_expires_at),
        }
      }

      const accessTokenExpiresAt = Date.now() + this.config.accessTokenTtlMs
      const refreshTokenExpiresAt = Number(row.refresh_expires_at)
      await client.query(`UPDATE remote_credentials SET access_hash=$2,access_expires_at=$3,
        refresh_hash=$4,recovery_refresh_hash=$5,recovery_nonce=$6,recovery_access_expires_at=$7,
        recovery_refresh_expires_at=$8,version=version+1,updated_at=now() WHERE device_id=$1`, [
        device.descriptor.deviceId, accessHash, accessTokenExpiresAt, nextRefreshHash, presentedHash, nonce,
        accessTokenExpiresAt, refreshTokenExpiresAt,
      ])
      return { ...pair, accessTokenExpiresAt, refreshTokenExpiresAt }
    })
  }

  async get(deviceId: string): Promise<DeviceRecord> {
    return activeDevice((await this.pool.query('SELECT * FROM remote_devices WHERE device_id=$1', [deviceId])).rows[0])
  }

  async getAuthorized(sourceId: string, targetId: string): Promise<DeviceRecord> {
    const source = await this.get(sourceId)
    const target = await this.get(targetId)
    if (source.ownerAccount !== target.ownerAccount || source.descriptor.role === target.descriptor.role) {
      throw new ApiError('MEMBERSHIP_REQUIRED', 403)
    }
    const host = source.descriptor.role === 'host' ? sourceId : targetId
    const client = source.descriptor.role === 'client' ? sourceId : targetId
    const result = await this.pool.query(`SELECT membership_id FROM remote_memberships
      WHERE account_id=$1 AND host_device_id=$2 AND client_device_id=$3`, [source.ownerAccount, host, client])
    if (!result.rowCount) throw new ApiError('MEMBERSHIP_REQUIRED', 403)
    return { ...target, membershipId: result.rows[0].membership_id }
  }

  async listHosts(accountId: string, clientDeviceId?: string): Promise<DeviceRecord[]> {
    const result = clientDeviceId
      ? await this.pool.query(`SELECT d.*,m.membership_id FROM remote_devices d
        JOIN remote_memberships m ON m.host_device_id=d.device_id AND m.client_device_id=$2
        WHERE d.owner_account=$1 AND d.revoked_at IS NULL AND d.descriptor->>'role'='host' ORDER BY d.device_id`, [accountId, clientDeviceId])
      : await this.pool.query(`SELECT * FROM remote_devices WHERE owner_account=$1
      AND revoked_at IS NULL AND descriptor->>'role'='host' ORDER BY device_id`, [accountId])
    return result.rows.map(deviceFromRow)
  }

  async revokeAccount(accountId: string, deviceId: string): Promise<void> {
    const result = await this.pool.query(`UPDATE remote_devices SET revoked_at=now(),updated_at=now()
      WHERE device_id=$1 AND owner_account=$2 AND revoked_at IS NULL`, [deviceId, accountId])
    if (!result.rowCount) {
      const existing = await this.pool.query('SELECT owner_account,revoked_at FROM remote_devices WHERE device_id=$1', [deviceId])
      if (!existing.rows[0]) throw new ApiError('DEVICE_NOT_FOUND', 404)
      if (existing.rows[0].owner_account !== accountId) throw new ApiError('DEVICE_OWNERSHIP_REQUIRED', 403)
      return
    }
    await this.pool.query('DELETE FROM remote_credentials WHERE device_id=$1', [deviceId])
    this.onInvalidate(deviceId)
  }

  async revokeSelf(deviceId: string): Promise<void> {
    await this.get(deviceId)
    await this.pool.query('UPDATE remote_devices SET revoked_at=now(),updated_at=now() WHERE device_id=$1', [deviceId])
    await this.pool.query('DELETE FROM remote_credentials WHERE device_id=$1', [deviceId])
    this.onInvalidate(deviceId)
  }

  async touch(deviceId: string, clientVersion?: string, harnessVersion?: string): Promise<void> {
    const device = await this.get(deviceId)
    const descriptor = {
      ...device.descriptor,
      ...(clientVersion ? { clientVersion: clientVersion.slice(0, 64) } : {}),
      ...(device.descriptor.role === 'host' && harnessVersion ? { harnessVersion: harnessVersion.slice(0, 64) } : {}),
    }
    await this.pool.query('UPDATE remote_devices SET descriptor=$2,last_seen_at=$3,updated_at=now() WHERE device_id=$1', [deviceId, descriptor, Date.now()])
  }
}
