import { describe, expect, it } from 'vitest'
import { MemoryRemoteStore } from './memory.js'
import { testConfig, testDevice } from '../test/helpers.js'

const hostId = '10000000-0000-4000-8000-000000000001'
const clientId = '10000000-0000-4000-8000-000000000002'

describe('MemoryRemoteStore', () => {
  it('issues credentials, authorizes only the same account and recovers a lost refresh response', async () => {
    const store = new MemoryRemoteStore(testConfig)
    const host = await store.register('account-a', testDevice('host', hostId, 1))
    const client = await store.register('account-a', testDevice('client', clientId, 2))
    await store.register('account-b', testDevice('client', '10000000-0000-4000-8000-000000000003', 3))

    expect((await store.authenticate(host.accessToken)).descriptor.deviceId).toBe(hostId)
    expect((await store.getAuthorized(clientId, hostId)).descriptor.role).toBe('host')
    await expect(store.getAuthorized('10000000-0000-4000-8000-000000000003', hostId)).rejects.toMatchObject({ code: 'MEMBERSHIP_REQUIRED' })

    const next = await store.refresh(clientId, client.refreshToken)
    const recovered = await store.refresh(clientId, client.refreshToken)
    expect(recovered).toEqual(next)
    await expect(store.refresh(clientId, client.refreshToken)).resolves.toEqual(next)
    await expect(store.refresh(clientId, next.refreshToken)).resolves.not.toEqual(next)
    await expect(store.refresh(clientId, client.refreshToken)).rejects.toMatchObject({ code: 'AUTH_INVALID' })
  })

  it('revokes credentials and prevents reusing a revoked identity', async () => {
    const store = new MemoryRemoteStore(testConfig)
    await store.register('account-a', testDevice('host', hostId, 1))
    await store.revokeAccount('account-a', hostId)
    await expect(store.authenticate('anything')).rejects.toMatchObject({ code: 'AUTH_INVALID' })
    await expect(store.get(hostId)).rejects.toMatchObject({ code: 'DEVICE_REVOKED' })
    await expect(store.register('account-a', testDevice('host', hostId, 1))).rejects.toMatchObject({ code: 'DEVICE_REVOKED' })
  })
})
