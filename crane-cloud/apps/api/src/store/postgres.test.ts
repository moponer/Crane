import { readFile } from 'node:fs/promises'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import { PostgresRemoteStore } from './postgres.js'
import { testConfig, testDevice } from '../test/helpers.js'

const hostId = '30000000-0000-4000-8000-000000000001'
const clientId = '30000000-0000-4000-8000-000000000002'

async function setup() {
  const db = newDb()
  const sql = await readFile(new URL('../db/001_remote.sql', import.meta.url), 'utf8')
  db.public.none(sql)
  db.public.none(await readFile(new URL('../db/003_membership_id.sql', import.meta.url), 'utf8'))
  const pool = new (db.adapters.createPg().Pool)()
  const store = new PostgresRemoteStore(pool, testConfig, false)
  return { pool, store }
}

describe('PostgresRemoteStore', () => {
  it('persists devices, membership and recoverable refresh rotation in SQL', async () => {
    const { pool, store } = await setup()
    const host = await store.register('account-a', testDevice('host', hostId, 1))
    const client = await store.register('account-a', testDevice('client', clientId, 2))
    expect((await store.authenticate(host.accessToken)).descriptor.deviceId).toBe(hostId)
    expect((await store.getAuthorized(clientId, hostId)).descriptor.role).toBe('host')
    expect((await store.getAuthorized(clientId, hostId)).membershipId).toMatch(/^m_/)
    expect((await store.listHosts('account-a', clientId))[0].membershipId).toMatch(/^m_/)
    expect((await store.listHosts('account-a')).map(device => device.descriptor.deviceId)).toEqual([hostId])
    expect((await store.listHosts('account-b')).length).toBe(0)

    const next = await store.refresh(clientId, client.refreshToken)
    expect(await store.refresh(clientId, client.refreshToken)).toEqual(next)
    await store.revokeAccount('account-a', hostId)
    await expect(store.get(hostId)).rejects.toMatchObject({ code: 'DEVICE_REVOKED' })
    await pool.end()
  })
})
