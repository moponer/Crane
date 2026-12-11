/**
 * 一次性导入：把仓库里 marketplace/ 的两个静态条目灌进云端数据库。
 *
 * 用法（在 crane-cloud 下）：
 *   pnpm --filter @crane/cloud-api marketplace:import
 *
 * 幂等：已存在的 (id, version) 直接跳过。导入即审核发布，因为这两个条目
 * 是官方种子；第三方投稿仍必须走账号投稿 + 管理员审核。
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Pool } from 'pg'
import { loadConfig } from '../src/config.js'
import { MarketplaceService } from '../src/marketplace/service.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../../..')

async function main(): Promise<void> {
  const config = loadConfig()
  const pool = new Pool({ connectionString: config.databaseUrl })
  const market = new MarketplaceService(pool, config.publicUrl)
  const owner = process.env.MARKETPLACE_IMPORT_OWNER || 'marketplace-import'

  try {
    const index = JSON.parse(await readFile(path.join(repoRoot, 'marketplace', 'index.json'), 'utf8')) as {
      extensions: Array<{ id: string; entry: string }>
    }
    for (const item of index.extensions) {
      const detailPath = path.join(repoRoot, 'marketplace', item.entry)
      const detail = JSON.parse(await readFile(detailPath, 'utf8')) as Record<string, any>
      const install = detail.install as { files?: Array<{ path: string }> }
      const files = []
      for (const file of install.files ?? []) {
        const source = path.join(repoRoot, 'extensions', detail.id, file.path)
        const buffer = await readFile(source)
        files.push({
          path: file.path,
          content_base64: buffer.toString('base64'),
          sha256: createHash('sha256').update(buffer).digest('hex'),
        })
      }
      const { files: _ignored, ...installWithoutFiles } = install
      const submission = {
        ...detail,
        install: installWithoutFiles,
        files,
      }
      const existing = await market.submissionsBy(owner)
      if (existing.some(entry => entry.id === detail.id && entry.version === detail.version)) {
        console.log(`skip ${detail.id}@${detail.version}: already imported`)
        continue
      }
      const result = await market.submit(owner, submission)
      await market.review(result.id, result.version, 'publish', undefined, 'import')
      console.log(`imported ${result.id}@${result.version}`)
    }
  } finally {
    await pool.end()
  }
}

await main()
