/**
 * 服务器端官方种子导入运行器（复用已部署的 dist，无需 pnpm/tsx）。
 *
 * 由 scripts/publish-marketplace-seed.ps1 上传到当前 release 的 app/ 目录执行：
 *   SEED_DIR=/www/wwwroot/crane-market-seed node seed-import-runtime.mjs
 *
 * SEED_DIR 需包含：marketplace/index.json、marketplace/<entry>、extensions/<id>/<file...>。
 * 幂等：已存在 (id,version) 会跳过；官方种子直接 publish。
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { Pool } from 'pg'
import { loadConfig } from './dist/config.js'
import { MarketplaceService } from './dist/marketplace/service.js'

const SEED = process.env.SEED_DIR || '/www/wwwroot/crane-market-seed'
const owner = process.env.MARKETPLACE_IMPORT_OWNER || 'marketplace-import'

const config = loadConfig()
const pool = new Pool({ connectionString: config.databaseUrl })
const market = new MarketplaceService(pool, config.publicUrl)

try {
  const index = JSON.parse(await readFile(path.join(SEED, 'marketplace', 'index.json'), 'utf8'))
  for (const item of index.extensions) {
    const detail = JSON.parse(await readFile(path.join(SEED, 'marketplace', item.entry), 'utf8'))
    const install = detail.install || {}
    const files = []
    for (const f of install.files || []) {
      const buf = await readFile(path.join(SEED, 'extensions', detail.id, f.path))
      files.push({
        path: f.path,
        content_base64: buf.toString('base64'),
        sha256: createHash('sha256').update(buf).digest('hex'),
      })
    }
    const { files: _ignored, ...installRest } = install
    const submission = { ...detail, type: detail.type || install.type, install: installRest, files }
    if (submission.has_ui === undefined && item.has_ui !== undefined) submission.has_ui = item.has_ui

    const existing = await market.submissionsBy(owner)
    if (existing.some((e) => e.id === detail.id && e.version === detail.version)) {
      console.log('skip', detail.id, detail.version, '(already imported)')
      continue
    }
    const r = await market.submit(owner, submission)
    await market.review(r.id, r.version, 'publish', undefined, 'import')
    console.log('imported', r.id, r.version)
  }
  console.log('DONE')
} catch (e) {
  console.error('ERR', (e && e.stack) || e)
  process.exitCode = 1
} finally {
  await pool.end()
}
