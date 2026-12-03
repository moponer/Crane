import type { AccountDeviceDescriptor, DeviceTokenPair } from '@dsh-remote/protocol'
import { ApiError } from '../errors.js'
import { hashToken, newSecret, successorPair, membershipId as makeMembershipId } from '../security.js'
import type { AppConfig } from '../config.js'
import type { DeviceRecord, RemoteStore } from './types.js'

type Credentials = {
  accessHash: string
  accessExpiresAt: number
  refreshHash: string
  refreshExpiresAt: number
  recoveryRefreshHash?: string
  recoveryNonce?: string
  recoveryAccessExpiresAt?: number
  recoveryRefreshExpiresAt?: number
}

export class MemoryRemoteStore implements RemoteStore {
  onInvalidate: (deviceId: string) => void = () => {}
  private readonly devices = new Map<string, DeviceRecord>()
  private readonly credentials = new Map<string, Credentials>()

  constructor(private readonly config: AppConfig) {}

  async register(accountId: string, descriptor: AccountDeviceDescriptor): Promise<DeviceTokenPair> {
    const previous = this.devices.get(descriptor.deviceId)
    if (previous?.revoked) throw new ApiError('DEVICE_REVOKED', 403)
    if (previous && (previous.ownerAccount !== accountId || previous.descriptor.identityKey !== descriptor.identityKey || previous.descriptor.role !== descriptor.role)) {
      throw new ApiError('PEER_IDENTITY_MISMATCH', 409)
    }
    this.devices.set(descriptor.deviceId, {
      descriptor: structuredClone(descriptor), ownerAccount: accountId, revoked: false, lastSeenAt: previous?.lastSeenAt ?? 0,
    })
    const pair = this.issue(descriptor.deviceId)
    return pair
  }

  private issue(deviceId: string): DeviceTokenPair {
    const accessToken = newSecret(), refreshToken = newSecret()
    const accessTokenExpiresAt = Date.now() + this.config.accessTokenTtlMs
    const refreshTokenExpiresAt = Date.now() + this.config.refreshTokenTtlMs
    this.credentials.set(deviceId, {
      accessHash: hashToken(accessToken), accessExpiresAt: accessTokenExpiresAt,
      refreshHash: hashToken(refreshToken), refreshExpiresAt: refreshTokenExpiresAt,
    })
    return { accessToken, refreshToken, accessTokenExpiresAt, refreshTokenExpiresAt }
  }

  async get(deviceId: string): Promise<DeviceRecord> {
    const device = this.devices.get(deviceId)
    if (!device) throw new ApiError('DEVICE_NOT_FOUND', 404)
    if (device.revoked) throw new ApiError('DEVICE_REVOKED', 403)
    return structuredClone(device)
  }

  async authenticate(accessToken: string): Promise<DeviceRecord> {
    const hash = hashToken(accessToken)
    for (const [deviceId, credential] of this.credentials) {
      if (credential.accessHash !== hash) continue
      if (credential.accessExpiresAt <= Date.now()) throw new ApiError('TOKEN_EXPIRED', 401)
      return this.get(deviceId)
    }
    throw new ApiError('AUTH_INVALID', 401)
  }

  async refresh(deviceId: string, refreshToken: string): Promise<DeviceTokenPair> {
    await this.get(deviceId)
    const credential = this.credentials.get(deviceId)
    if (!credential) throw new ApiError('AUTH_INVALID', 401)
    const hash = hashToken(refreshToken)
    const current = credential.refreshHash === hash
    const recovery = credential.recoveryRefreshHash === hash
    if (!current && !recovery) throw new ApiError('AUTH_INVALID', 401)
    if (current && credential.refreshExpiresAt <= Date.now()) throw new ApiError('TOKEN_EXPIRED', 401)
    if (recovery && (credential.recoveryRefreshExpiresAt ?? 0) <= Date.now()) throw new ApiError('TOKEN_EXPIRED', 401)
    const nonce = recovery ? credential.recoveryNonce : newSecret()
    if (!nonce) throw new ApiError('INTERNAL_ERROR', 503, true)
    const pair = successorPair(refreshToken, nonce, deviceId)
    if (recovery) {
      if (credential.refreshHash !== hashToken(pair.refreshToken) || credential.accessHash !== hashToken(pair.accessToken)) {
        throw new ApiError('INTERNAL_ERROR', 503, true)
      }
      return { ...pair, accessTokenExpiresAt: credential.recoveryAccessExpiresAt!, refreshTokenExpiresAt: credential.recoveryRefreshExpiresAt! }
    }
    const accessTokenExpiresAt = Date.now() + this.config.accessTokenTtlMs
    this.credentials.set(deviceId, {
      accessHash: hashToken(pair.accessToken), accessExpiresAt: accessTokenExpiresAt,
      refreshHash: hashToken(pair.refreshToken), refreshExpiresAt: credential.refreshExpiresAt,
      recoveryRefreshHash: hash, recoveryNonce: nonce,
      recoveryAccessExpiresAt: accessTokenExpiresAt, recoveryRefreshExpiresAt: credential.refreshExpiresAt,
    })
    return { ...pair, accessTokenExpiresAt, refreshTokenExpiresAt: credential.refreshExpiresAt }
  }

  async getAuthorized(sourceId: string, targetId: string): Promise<DeviceRecord> {
    const source = await this.get(sourceId), target = await this.get(targetId)
    if (source.ownerAccount !== target.ownerAccount || source.descriptor.role === target.descriptor.role) {
      throw new ApiError('MEMBERSHIP_REQUIRED', 403)
    }
    return { ...target, membershipId: makeMembershipId(source.ownerAccount, source.descriptor.role === 'host' ? sourceId : targetId, source.descriptor.role === 'client' ? sourceId : targetId) }
  }

  async listHosts(accountId: string, clientDeviceId?: string): Promise<DeviceRecord[]> {
    return [...this.devices.values()]
      .filter(device => device.ownerAccount === accountId && !device.revoked && device.descriptor.role === 'host')
      .sort((a, b) => a.descriptor.deviceId.localeCompare(b.descriptor.deviceId))
      .map(device => ({
        ...structuredClone(device),
        ...(clientDeviceId ? { membershipId: makeMembershipId(accountId, device.descriptor.deviceId, clientDeviceId) } : {}),
      }))
  }

  async revokeAccount(accountId: string, deviceId: string): Promise<void> {
    const device = await this.get(deviceId)
    if (device.ownerAccount !== accountId) throw new ApiError('DEVICE_OWNERSHIP_REQUIRED', 403)
    await this.revoke(deviceId)
  }

  async revokeSelf(deviceId: string): Promise<void> {
    await this.get(deviceId)
    await this.revoke(deviceId)
  }

  private async revoke(deviceId: string): Promise<void> {
    const device = this.devices.get(deviceId)!
    device.revoked = true
    this.credentials.delete(deviceId)
    this.onInvalidate(deviceId)
  }

  async touch(deviceId: string, clientVersion?: string, harnessVersion?: string): Promise<void> {
    const device = this.devices.get(deviceId)
    if (!device) throw new ApiError('DEVICE_NOT_FOUND', 404)
    device.lastSeenAt = Date.now()
    if (clientVersion) device.descriptor.clientVersion = clientVersion.slice(0, 64)
    if (device.descriptor.role === 'host' && harnessVersion) device.descriptor.harnessVersion = harnessVersion.slice(0, 64)
  }
}
