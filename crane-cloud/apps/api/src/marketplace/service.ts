import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { ApiError } from '../errors.js'
import {
  marketplaceSubmissionSchema,
  type MarketplacePublicEntry,
  type MarketplacePublicIndex,
  type MarketplaceRevokedVersion,
  type MarketplaceSubmission,
} from './types.js'

const MAX_FILE_BYTES = 512 * 1024
const MAX_TOTAL_BYTES = 2 * 1024 * 1024

type Queryable = Pool | PoolClient

function parseJson(value: unknown): Record<string, any> {
  if (typeof value === 'string') return JSON.parse(value) as Record<string, any>
  return (value ?? {}) as Record<string, any>
}

/**
 * 扩展市场领域服务。
 *
 * 事实源只有数据库：投稿落 pending，管理员 review 才能进入公开索引；
 * 下架同时隐藏索引、让资产 404，并向桌面端下发 revoked 列表。
 */
export class MarketplaceService {
  constructor(private readonly pool: Pool, private readonly publicUrl: string) {}

  private assetUrl(id: string, version: string, path: string): string {
    const encodedPath = path.split('/').map(encodeURIComponent).join('/')
    return `${this.publicUrl}/api/v1/marketplace/assets/${encodeURIComponent(id)}/${encodeURIComponent(version)}/${encodedPath}`
  }

  private async bumpRevision(queryable: Queryable = this.pool): Promise<number> {
    const result = await queryable.query(
      'INSERT INTO marketplace_revisions(changed_at) VALUES (now()) RETURNING revision',
    )
    return Number(result.rows[0].revision)
  }

  private async latestRevision(): Promise<{ revision: number; changedAt: string }> {
    const result = await this.pool.query(
      'SELECT revision,changed_at FROM marketplace_revisions ORDER BY revision DESC LIMIT 1',
    )
    const row = result.rows[0]
    return {
      revision: Number(row?.revision ?? 0),
      changedAt: row ? new Date(row.changed_at).toISOString() : new Date(0).toISOString(),
    }
  }

  /** 账号投稿：校验 base64 / sha256 / 体积，事务写入包、版本与资产。 */
  async submit(accountId: string, raw: unknown): Promise<{ id: string; version: string; status: string }> {
    const input: MarketplaceSubmission = marketplaceSubmissionSchema.parse(raw)

    const decoded = input.files.map((file) => {
      const buffer = Buffer.from(file.content_base64, 'base64')
      // base64 解码不会报错，必须做往返比较才能拦住非法输入。
      if (buffer.toString('base64').replace(/=+$/, '') !== file.content_base64.replace(/=+$/, '')) {
        throw new ApiError('MARKETPLACE_INVALID_BASE64', 400)
      }
      if (buffer.length > MAX_FILE_BYTES) throw new ApiError('MARKETPLACE_FILE_TOO_LARGE', 413)
      // 资产约定为文本源文件；二进制内容用 fatal 解码拦住，避免存进去再取出来是乱码。
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      } catch {
        throw new ApiError('MARKETPLACE_ASSET_NOT_TEXT', 400)
      }
      const digest = createHash('sha256').update(buffer).digest('hex')
      if (digest !== file.sha256.toLowerCase()) {
        throw new ApiError('MARKETPLACE_SHA256_MISMATCH', 400)
      }
      return { path: file.path, buffer, sha256: digest }
    })
    const totalBytes = decoded.reduce((sum, file) => sum + file.buffer.length, 0)
    if (totalBytes > MAX_TOTAL_BYTES) throw new ApiError('MARKETPLACE_PAYLOAD_TOO_LARGE', 413)

    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const owner = await client.query('SELECT submitted_by FROM marketplace_packages WHERE id=$1', [input.id])
      if (owner.rowCount) {
        // 包的 id 归首次投稿者；别人只能给已有包发新版本（且必须是 owner）。
        if (owner.rows[0].submitted_by !== accountId) throw new ApiError('MARKETPLACE_ID_OWNED', 403)
      } else {
        const nameOwner = await client.query('SELECT id FROM marketplace_packages WHERE name=$1', [input.name])
        if (nameOwner.rowCount && nameOwner.rows[0].id !== input.id) {
          throw new ApiError('MARKETPLACE_NAME_TAKEN', 409)
        }
        await client.query(
          `INSERT INTO marketplace_packages(id,name,author,status,submitted_by)
           VALUES($1,$2,$3,'pending',$4)`,
          [input.id, input.name, input.author ?? null, accountId],
        )
      }
      const existingVersion = await client.query(
        'SELECT 1 FROM marketplace_versions WHERE package_id=$1 AND version=$2',
        [input.id, input.version],
      )
      if (existingVersion.rowCount) throw new ApiError('MARKETPLACE_VERSION_EXISTS', 409)

      const manifest = this.toManifest(input)
      await client.query(
        `INSERT INTO marketplace_versions(package_id,version,manifest,status,submitted_by)
         VALUES($1,$2,$3,'pending',$4)`,
        [input.id, input.version, JSON.stringify(manifest), accountId],
      )
      for (const file of decoded) {
        await client.query(
          `INSERT INTO marketplace_assets(package_id,version,path,content,sha256,size_bytes)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [input.id, input.version, file.path, file.buffer.toString('utf8'), file.sha256, file.buffer.length],
        )
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    return { id: input.id, version: input.version, status: 'pending' }
  }

  /** 公开 manifest：只保留安装所需元数据与云端资产 URL，不含投稿者信息。 */
  private toManifest(input: MarketplaceSubmission): Record<string, unknown> {
    const manifest: Record<string, unknown> = {
      id: input.id,
      name: input.name,
      version: input.version,
      title: input.title,
      description: input.description,
      type: input.type,
      install: {
        ...input.install,
        files: input.files.map(file => ({
          path: file.path,
          url: this.assetUrl(input.id, input.version, file.path),
          sha256: file.sha256,
        })),
      },
    }
    for (const key of ['author', 'license', 'repository', 'readme', 'tags', 'has_ui', 'ui', 'permissions', 'platforms', 'requirements'] as const) {
      const value = input[key]
      if (value !== undefined) manifest[key] = value
    }
    return manifest
  }

  /** 我的投稿：只读本人包与版本。 */
  async submissionsBy(accountId: string) {
    const result = await this.pool.query(
      `SELECT p.id,p.name,p.status AS package_status,
              v.version,v.status AS version_status,v.reject_reason,
              v.submitted_at,v.reviewed_at,v.published_at
       FROM marketplace_packages p
       LEFT JOIN marketplace_versions v ON v.package_id=p.id
       WHERE p.submitted_by=$1
       ORDER BY COALESCE(v.submitted_at,p.created_at) DESC LIMIT 200`,
      [accountId],
    )
    return result.rows.map(row => ({
      id: row.id,
      name: row.name,
      version: row.version,
      status: row.version_status ?? row.package_status,
      rejectReason: row.reject_reason ?? null,
      submittedAt: row.submitted_at ? new Date(row.submitted_at).toISOString() : null,
      reviewedAt: row.reviewed_at ? new Date(row.reviewed_at).toISOString() : null,
      publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
    }))
  }

  /** 公开索引：每个包只暴露最新 published 版本，并附带 revision 与下架清单。 */
  async publicIndex(): Promise<MarketplacePublicIndex> {
    const { revision, changedAt } = await this.latestRevision()
    const packages = await this.pool.query(
      `SELECT id,name,author FROM marketplace_packages WHERE status='published'`,
    )
    const versions = await this.pool.query(
      `SELECT package_id,version,manifest FROM marketplace_versions
       WHERE status='published' ORDER BY published_at DESC`,
    )
    const latest = new Map<string, { version: string; manifest: Record<string, any> }>()
    for (const row of versions.rows) {
      if (latest.has(row.package_id)) continue
      latest.set(row.package_id, { version: row.version, manifest: parseJson(row.manifest) })
    }
    const extensions: MarketplacePublicEntry[] = []
    for (const pkg of packages.rows) {
      const entry = latest.get(pkg.id)
      if (!entry) continue
      const manifest = entry.manifest
      extensions.push({
        id: pkg.id,
        name: pkg.name,
        version: entry.version,
        title: String(manifest.title ?? pkg.name),
        description: String(manifest.description ?? ''),
        ...(pkg.author ? { author: pkg.author } : {}),
        ...(Array.isArray(manifest.tags) ? { tags: manifest.tags } : {}),
        type: String(manifest.type ?? 'stdio'),
        has_ui: Boolean(manifest.ui) || manifest.has_ui === true,
        // 相对路径：桌面端按 index URL 所在目录解析，得到 /api/v1/marketplace/extensions/...
        entry: `extensions/${encodeURIComponent(pkg.id)}/${encodeURIComponent(entry.version)}`,
      })
    }
    return {
      marketplace: 'crane',
      version: revision,
      updated_at: changedAt,
      description: 'Crane 扩展市场官方索引，由云端审核发布。',
      extensions,
    }
  }

  /** 公开详情：只有 published 版本可读。 */
  async detail(id: string, version: string): Promise<Record<string, unknown>> {
    const result = await this.pool.query(
      `SELECT manifest FROM marketplace_versions
       WHERE package_id=$1 AND version=$2 AND status='published'`,
      [id, version],
    )
    if (!result.rowCount) throw new ApiError('MARKETPLACE_NOT_FOUND', 404)
    return parseJson(result.rows[0].manifest)
  }

  /** 资产正文：下架版本立即 404；ETag 用 sha256，与桌面下载校验同一值。 */
  async asset(id: string, version: string, path: string): Promise<{ content: string; sha256: string }> {
    const result = await this.pool.query(
      `SELECT a.content,a.sha256 FROM marketplace_assets a
       JOIN marketplace_versions v ON v.package_id=a.package_id AND v.version=a.version
       WHERE a.package_id=$1 AND a.version=$2 AND a.path=$3 AND v.status='published'`,
      [id, version, path],
    )
    if (!result.rowCount) throw new ApiError('MARKETPLACE_ASSET_NOT_FOUND', 404)
    return { content: result.rows[0].content as string, sha256: result.rows[0].sha256 as string }
  }

  /** 已下架版本：桌面端据此禁用本机已装扩展。 */
  async revoked(): Promise<MarketplaceRevokedVersion[]> {
    const result = await this.pool.query(
      `SELECT package_id AS id,version FROM marketplace_versions WHERE status='taken_down'`,
    )
    return result.rows.map(row => ({ id: row.id, version: row.version }))
  }

  /** 廉价轮询：since 已是最新 revision 时不返回 revoked 正文。 */
  async state(since?: number): Promise<{ revision: number; revoked: MarketplaceRevokedVersion[] }> {
    const { revision } = await this.latestRevision()
    if (since !== undefined && Number.isFinite(since) && since >= revision) return { revision, revoked: [] }
    return { revision, revoked: await this.revoked() }
  }

  /** 管理后台列表。 */
  async adminList() {
    const result = await this.pool.query(
      `SELECT p.id,p.name,p.author,p.status AS package_status,p.submitted_by,p.created_at,p.updated_at,
              v.version,v.status AS version_status,v.manifest,v.submitted_at,v.reviewed_by,v.reviewed_at,
              v.reject_reason,v.published_at
       FROM marketplace_packages p
       LEFT JOIN marketplace_versions v ON v.package_id=p.id
       ORDER BY COALESCE(v.submitted_at,p.created_at) DESC LIMIT 500`,
    )
    return result.rows.map(row => ({
      id: row.id,
      name: row.name,
      author: row.author ?? null,
      packageStatus: row.package_status,
      submittedBy: row.submitted_by,
      version: row.version ?? null,
      versionStatus: row.version_status ?? null,
      title: row.version ? String(parseJson(row.manifest).title ?? row.name) : null,
      rejectReason: row.reject_reason ?? null,
      reviewedBy: row.reviewed_by ?? null,
      submittedAt: row.submitted_at ? new Date(row.submitted_at).toISOString() : null,
      publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
    }))
  }

  /** 审核：只有 pending 版本可发布或拒绝；每次变更都推进 revision。 */
  async review(id: string, version: string, decision: 'publish' | 'reject', reason: string | undefined, reviewer: string): Promise<void> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const current = await client.query(
        'SELECT status FROM marketplace_versions WHERE package_id=$1 AND version=$2',
        [id, version],
      )
      if (!current.rowCount) throw new ApiError('MARKETPLACE_NOT_FOUND', 404)
      if (current.rows[0].status !== 'pending') throw new ApiError('MARKETPLACE_NOT_PENDING', 409)
      if (decision === 'publish') {
        await client.query(
          `UPDATE marketplace_versions SET status='published',reviewed_by=$3,reviewed_at=now(),
           published_at=now(),reject_reason=NULL WHERE package_id=$1 AND version=$2`,
          [id, version, reviewer],
        )
        await client.query(
          `UPDATE marketplace_packages SET status='published',updated_at=now() WHERE id=$1`,
          [id],
        )
      } else {
        await client.query(
          `UPDATE marketplace_versions SET status='rejected',reviewed_by=$3,reviewed_at=now(),reject_reason=$4
           WHERE package_id=$1 AND version=$2`,
          [id, version, reviewer, reason ?? null],
        )
      }
      await this.bumpRevision(client)
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  /** 下架：隐藏索引、资产转 404，并把 (id, version) 推给桌面禁用本地副本。 */
  async takedown(id: string, version: string | undefined, allVersions: boolean, reason: string, reviewer: string): Promise<void> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const target = await client.query(
        `SELECT version FROM marketplace_versions
         WHERE package_id=$1 AND status='published' AND ($2::text IS NULL OR version=$2)`,
        [id, version ?? null],
      )
      if (!target.rowCount) throw new ApiError('MARKETPLACE_NOT_FOUND', 404)
      const versions = allVersions
        ? target.rows.map(row => row.version as string)
        : [version as string]
      for (const item of versions) {
        await client.query(
          `UPDATE marketplace_versions SET status='taken_down',reviewed_by=$3,reviewed_at=now(),reject_reason=$4
           WHERE package_id=$1 AND version=$2`,
          [id, item, reviewer, reason],
        )
      }
      if (allVersions) {
        await client.query(
          `UPDATE marketplace_packages SET status='taken_down',updated_at=now() WHERE id=$1`,
          [id],
        )
      }
      await this.bumpRevision(client)
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  /** 恢复：把已下架版本重新发布，清掉拒绝原因。 */
  async restore(id: string, reviewer: string): Promise<void> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await client.query(
        `UPDATE marketplace_versions SET status='published',reviewed_by=$2,reviewed_at=now(),
         published_at=now(),reject_reason=NULL
         WHERE package_id=$1 AND status='taken_down'`,
        [id, reviewer],
      )
      if (!result.rowCount) throw new ApiError('MARKETPLACE_NOT_FOUND', 404)
      await client.query(
        `UPDATE marketplace_packages SET status='published',updated_at=now() WHERE id=$1`,
        [id],
      )
      await this.bumpRevision(client)
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }
}
