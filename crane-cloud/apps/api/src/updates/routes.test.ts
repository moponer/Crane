import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { AppConfig } from '../config.js'
import { testConfig } from '../test/helpers.js'
import { registerUpdateRoutes } from './routes.js'

const INSTALLER = 'Crane-win32-x64-setup.exe'
const EXE = Buffer.from('fake-installer-bytes-for-hash')

let dir: string
let app: import('fastify').FastifyInstance
let base: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'crane-updates-'))
  await writeFile(path.join(dir, INSTALLER), EXE)
  const config: AppConfig = { ...testConfig, updateAssetsDir: dir, adminApiKey: 'test-admin-key' }
  app = Fastify()
  registerUpdateRoutes(app, config)
  await app.listen({ host: '127.0.0.1', port: 0 })
  const address = app.server.address()
  if (!address || typeof address === 'string') throw new Error('missing port')
  base = `http://127.0.0.1:${address.port}`
})

afterEach(async () => {
  await app.close()
  await rm(dir, { recursive: true, force: true })
})

describe('update feed', () => {
  it('404s before a version is published', async () => {
    const response = await fetch(`${base}/updates/installer.yml`)
    expect(response.status).toBe(404)
  })

  it('serves a sha512 manifest matching the installer bytes', async () => {
    // Publish directly through the on-disk release record (the admin endpoint
    // is covered separately); here we verify the public feed contract.
    const sha512 = createHash('sha512').update(EXE).digest('base64')
    await writeFile(path.join(dir, 'release.json'), JSON.stringify({
      version: '1.61.10',
      installer: INSTALLER,
      size: EXE.length,
      sha512,
      releasedAt: new Date().toISOString(),
    }))

    const manifest = await (await fetch(`${base}/updates/installer.yml`)).text()
    expect(manifest).toContain('version: "1.61.10"')
    expect(manifest).toContain(`url: "${INSTALLER}"`)
    expect(manifest).toContain(`sha512: "${sha512}"`)
    expect(manifest).toContain(`size: ${EXE.length}`)

    const exe = await fetch(`${base}/updates/${INSTALLER}`)
    expect(exe.status).toBe(200)
    expect(Buffer.from(await exe.arrayBuffer()).equals(EXE)).toBe(true)
  })

  it('refuses installer names other than the published one', async () => {
    const sha512 = createHash('sha512').update(EXE).digest('base64')
    await writeFile(path.join(dir, 'release.json'), JSON.stringify({
      version: '1.61.10', installer: INSTALLER, size: EXE.length, sha512,
      releasedAt: new Date().toISOString(),
    }))
    const response = await fetch(`${base}/updates/../etc/passwd`)
    expect(response.status).not.toBe(200)
  })

  it('publishes and serves the Android APK feed with sha256 and cleans old APKs', async () => {
    const mobileDir = path.join(dir, 'mobile')
    await mkdir(mobileDir, { recursive: true })
    const apk = Buffer.from('fake-mobile-apk-bytes')
    await writeFile(path.join(mobileDir, 'Crane-mobile-0.1.1.apk'), apk)
    const publish = await fetch(`${base}/v1/admin/updates/mobile/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-crane-admin-key': 'test-admin-key' },
      body: JSON.stringify({ version: '0.1.1', versionCode: 2, apk: 'Crane-mobile-0.1.1.apk', notes: 'fixes' }),
    })
    expect(publish.status).toBe(200)
    const published = await publish.json() as Record<string, unknown>
    expect(published).toMatchObject({
      version: '0.1.1',
      versionCode: 2,
      apk: 'Crane-mobile-0.1.1.apk',
      size: apk.length,
      url: '/updates/mobile/Crane-mobile-0.1.1.apk',
      notes: 'fixes',
    })
    expect(published.sha256).toBe(createHash('sha256').update(apk).digest('hex'))

    const latest = await fetch(`${base}/updates/mobile/latest.json`)
    expect(latest.status).toBe(200)
    expect(await latest.json()).toMatchObject({ version: '0.1.1', versionCode: 2, size: apk.length })

    const download = await fetch(`${base}/updates/mobile/Crane-mobile-0.1.1.apk`)
    expect(download.status).toBe(200)
    expect(download.headers.get('content-type')).toContain('application/vnd.android.package-archive')
    expect(Buffer.from(await download.arrayBuffer()).equals(apk)).toBe(true)
    expect((await fetch(`${base}/updates/mobile/other.apk`)).status).toBe(404)

    const nextApk = Buffer.from('next-mobile-apk-bytes')
    await writeFile(path.join(mobileDir, 'Crane-mobile-0.1.2.apk'), nextApk)
    const republish = await fetch(`${base}/v1/admin/updates/mobile/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-crane-admin-key': 'test-admin-key' },
      body: JSON.stringify({ version: '0.1.2', versionCode: 3, apk: 'Crane-mobile-0.1.2.apk' }),
    })
    expect(republish.status).toBe(200)
    expect((await fetch(`${base}/updates/mobile/Crane-mobile-0.1.1.apk`)).status).toBe(404)
    expect((await fetch(`${base}/updates/mobile/Crane-mobile-0.1.2.apk`)).status).toBe(200)
  })

  it('requires admin auth for mobile publish and 404s before any release exists', async () => {
    const unauthorized = await fetch(`${base}/v1/admin/updates/mobile/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: '0.1.1' }),
    })
    expect(unauthorized.status).toBe(401)
    const missing = await fetch(`${base}/v1/admin/updates/mobile/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-crane-admin-key': 'test-admin-key' },
      body: JSON.stringify({ version: '0.1.1' }),
    })
    expect(missing.status).toBe(404)
    expect((await fetch(`${base}/updates/mobile/latest.json`)).status).toBe(404)
  })
})
