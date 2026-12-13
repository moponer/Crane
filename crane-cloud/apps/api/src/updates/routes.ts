import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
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

type Release = { version: string; installer: string; size: number; sha512: string; releasedAt: string }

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
