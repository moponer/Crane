import type { AccountDeviceDescriptor, DeviceTokenPair } from '@dsh-remote/protocol'

export interface DeviceRecord {
  descriptor: AccountDeviceDescriptor
  ownerAccount: string
  revoked: boolean
  lastSeenAt: number
  membershipId?: string
}

export interface RemoteStore {
  onInvalidate: (deviceId: string) => void
  register(accountId: string, descriptor: AccountDeviceDescriptor): Promise<DeviceTokenPair>
  refresh(deviceId: string, refreshToken: string): Promise<DeviceTokenPair>
  authenticate(accessToken: string): Promise<DeviceRecord>
  get(deviceId: string): Promise<DeviceRecord>
  getAuthorized(sourceId: string, targetId: string): Promise<DeviceRecord>
  listHosts(accountId: string, clientDeviceId?: string): Promise<DeviceRecord[]>
  revokeAccount(accountId: string, deviceId: string): Promise<void>
  revokeSelf(deviceId: string): Promise<void>
  touch(deviceId: string, clientVersion?: string, harnessVersion?: string): Promise<void>
}
