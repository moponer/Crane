import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import { ApiError } from '../errors.js'
import { requireAdminSession } from '../admin/auth.js'

/**
 * Desktop auto-update feed served from our own infrastructure.
 *
 * electron-updater's generic provider fetches `<base>/installer.yml` (or
 * `latest.yml` for ZIP copies) and downloads every `files[].url` relative to
 * that base. GitHub releases only carry the setup exe, never a channel
 * manifest, so the GitHub provider can never resolve a version. This feed is
 * the source of truth instead.
 *
 * The installer binary is placed on disk by the release deploy; this module
 * only exposes it and generates the channel manifests. No large upload goes
 * through the API.
 */

const INSTALLER_FILE = 'Crane-win32-x64-setup.exe'
const RELEASE_FILE = 'release.json'
const publishSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  installer: z.string().regex(/^[A-Za-z0-9._-]+$/).optional(),
})

const MOBILE_DIR = 'mobile'
const MOBILE_RELEASE_FILE = 'release.json'
const MOBILE_APK_FILE = 'Crane-mobile.apk'
const mobilePublishSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  versionCode: z.number().int().min(1).max(2_000_000_000).optional(),
  apk: z.string().regex(/^[A-Za-z0-9._-]+\.apk$/).optional(),
  notes: z.string().max(4000).optional(),
})

type Release = { version: string; installer: string; size: number; sha512: string; releasedAt: string }
type MobileRelease = {
  version: string
  versionCode?: number
  apk: string
  size: number
  sha256: string
  url: string
  releasedAt: string
  notes?: string
}

function yamlString(value: string): string {
  return JSON.stringify(value)
}

async function ensureAssetsDir(config: AppConfig): Promise<string> {
  if (!config.updateAssetsDir) throw new ApiError('UPDATES_NOT_CONFIGURED', 404, true)
  const dir = path.resolve(config.updateAssetsDir)
  await mkdir(dir, { recursive: true })
  return dir
}

async function readRelease(dir: string): Promise<Release> {
  try {
    return JSON.parse(await readFile(path.join(dir, RELEASE_FILE), 'utf8')) as Release
  } catch {
    throw new ApiError('UPDATES_NOT_PUBLISHED', 404, true)
  }
}

async function hashFile(filePath: string): Promise<{ size: number; sha512: string }> {
  const content = await readFile(filePath).catch(() => null)
  if (!content) throw new ApiError('UPDATES_INSTALLER_MISSING', 404, true)
  return { size: content.length, sha512: createHash('sha512').update(content).digest('base64') }
}

async function hashMobileFile(filePath: string): Promise<{ size: number; sha256: string }> {
  const content = await readFile(filePath).catch(() => null)
  if (!content) throw new ApiError('UPDATES_MOBILE_APK_MISSING', 404, true)
  return { size: content.length, sha256: createHash('sha256').update(content).digest('hex') }
}

async function mobileDir(config: AppConfig): Promise<string> {
  const dir = path.join(await ensureAssetsDir(config), MOBILE_DIR)
  await mkdir(dir, { recursive: true })
  return dir
}

async function readMobileRelease(dir: string): Promise<MobileRelease> {
  try {
    return JSON.parse(await readFile(path.join(dir, MOBILE_RELEASE_FILE), 'utf8')) as MobileRelease
  } catch {
    throw new ApiError('UPDATES_MOBILE_NOT_PUBLISHED', 404, true)
  }
}

function buildManifest(release: Release): string {
  return [
    `version: ${yamlString(release.version)}`,
    'files:',
    `  - url: ${yamlString(release.installer)}`,
    `    sha512: ${yamlString(release.sha512)}`,
    `    size: ${release.size}`,
    `path: ${yamlString(release.installer)}`,
    `sha512: ${yamlString(release.sha512)}`,
    `releaseDate: ${yamlString(release.releasedAt)}`,
    '',
  ].join('\n')
}

export function registerUpdateRoutes(app: FastifyInstance, config: AppConfig): void {
  /** Public channel manifest — the updater checks before any login exists. */
  const serveManifest = async (_request: unknown, reply: import('fastify').FastifyReply) => {
    const dir = await ensureAssetsDir(config)
    const release = await readRelease(dir)
    reply.header('Content-Type', 'text/yaml; charset=utf-8')
    reply.header('Cache-Control', 'no-cache')
    return reply.send(buildManifest(release))
  }
  app.get('/updates/installer.yml', serveManifest)
  app.get('/updates/latest.yml', serveManifest)

  /** Public installer binary — strict allowlist, no path traversal. */
  app.get('/updates/:file', async (request, reply) => {
    const file = (request.params as { file: string }).file
    const dir = await ensureAssetsDir(config)
    const release = await readRelease(dir)
    if (file !== release.installer) throw new ApiError('NOT_FOUND', 404)
    const content = await readFile(path.join(dir, release.installer)).catch(() => null)
    if (!content) throw new ApiError('UPDATES_INSTALLER_MISSING', 404, true)
    reply.header('Content-Type', 'application/octet-stream')
    reply.header('Content-Length', String(content.length))
    reply.header('Cache-Control', 'no-cache')
    return reply.send(content)
  })

  /** Public Android update feed: latest version metadata, no login required. */
  app.get('/updates/mobile/latest.json', async (_request, reply) => {
    const dir = await mobileDir(config)
    const release = await readMobileRelease(dir)
    const apk = path.join(dir, release.apk)
    const info = await stat(apk).catch(() => null)
    if (!info) throw new ApiError('UPDATES_MOBILE_APK_MISSING', 404, true)
    reply.header('Content-Type', 'application/json; charset=utf-8')
    reply.header('Cache-Control', 'no-cache')
    return reply.send({ ...release, size: info.size })
  })

  /** Public Android APK download — strict allowlist of the published filename. */
  app.get('/updates/mobile/:file', async (request, reply) => {
    const file = (request.params as { file: string }).file
    const dir = await mobileDir(config)
    const release = await readMobileRelease(dir)
    if (file !== release.apk) throw new ApiError('NOT_FOUND', 404)
    const apkPath = path.join(dir, release.apk)
    const content = await readFile(apkPath).catch(() => null)
    if (!content) throw new ApiError('UPDATES_MOBILE_APK_MISSING', 404, true)
    reply.header('Content-Type', 'application/vnd.android.package-archive')
    reply.header('Content-Length', String(content.length))
    reply.header('Cache-Control', 'no-cache')
    return reply.send(content)
  })

  /**
   * Admin: publish a new Android APK. The APK is already on disk under
   * <updates dir>/mobile/ (deployed via scp/ops); this records the version and
   * hashes the file. Previous APK files are removed so only the current build
   * is served.
   */
  app.post('/v1/admin/updates/mobile/publish', async request => {
    requireAdminSession(request, config)
    const body = mobilePublishSchema.parse(request.body)
    const dir = await mobileDir(config)
    const apk = body.apk ?? MOBILE_APK_FILE
    const { size, sha256 } = await hashMobileFile(path.join(dir, apk))
    let previous: MobileRelease | undefined
    try { previous = await readMobileRelease(dir) } catch { /* first publish */ }
    const release: MobileRelease = {
      version: body.version,
      ...(body.versionCode === undefined ? {} : { versionCode: body.versionCode }),
      apk,
      size,
      sha256,
      url: `/updates/mobile/${apk}`,
      releasedAt: new Date().toISOString(),
      ...(body.notes === undefined ? {} : { notes: body.notes }),
    }
    await writeFile(path.join(dir, MOBILE_RELEASE_FILE), JSON.stringify(release), 'utf8')
    if (previous !== undefined && previous.apk !== apk) {
      await unlink(path.join(dir, previous.apk)).catch(() => undefined)
    }
    return release
  })

  /**
   * Admin: publish a new version. The exe is already on disk (deploy copies it
   * into UPDATE_ASSETS_DIR); this only records the version and regenerates both
   * channel manifests with fresh sha512/size.
   */
  app.post('/v1/admin/updates/publish', async request => {
    requireAdminSession(request, config)
    const body = publishSchema.parse(request.body)
    const dir = await ensureAssetsDir(config)
    const installer = body.installer ?? INSTALLER_FILE
    const { size, sha512 } = await hashFile(path.join(dir, installer))
    const release: Release = {
      version: body.version,
      installer,
      size,
      sha512,
      releasedAt: new Date().toISOString(),
    }
    await writeFile(path.join(dir, RELEASE_FILE), JSON.stringify(release), 'utf8')
    const manifest = buildManifest(release)
    await writeFile(path.join(dir, 'installer.yml'), manifest, 'utf8')
    await writeFile(path.join(dir, 'latest.yml'), manifest, 'utf8')
    return release
  })
}
