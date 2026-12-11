import { z } from 'zod'

/** 与桌面端 types/marketplace.ts 对齐：id/name 用同一套安全字符集。 */
export const marketplaceIdSchema = z.string().regex(/^[a-z][a-z0-9._-]{0,63}$/)
export const marketplaceVersionSchema = z.string().regex(/^[0-9][0-9A-Za-z.-]{0,31}$/)

/** 拒绝绝对路径、盘符与 ..，保证资产只能落在扩展目录内。 */
export const assetPathSchema = z.string().min(1).max(512).refine((value) => {
  const normalized = value.replace(/\\/g, '/')
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return false
  return normalized.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')
}, 'asset path must be a safe relative path')

/** 投稿传输用 base64；单文件 ≤512 KiB，总量在 service 里校验。 */
export const marketplaceAssetSubmissionSchema = z.object({
  path: assetPathSchema,
  content_base64: z.string().min(1).max(700_000),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
}).strict()

export const marketplaceInstallSubmissionSchema = z.object({
  type: z.enum(['stdio', 'streamable_http']),
  cmd: z.string().max(256).optional(),
  uri: z.string().max(512).optional(),
  args_template: z.array(z.string().max(1024)).max(64).optional(),
  timeout: z.number().int().min(1).max(3600).optional(),
  note: z.string().max(1024).optional(),
  steps: z.array(z.string().max(512)).max(32).optional(),
  install_deps: z.boolean().optional(),
  install_deps_timeout: z.number().int().min(1).max(3600).optional(),
}).strict()

export const marketplaceUiSubmissionSchema = z.object({
  resources: z.array(z.object({
    uri: z.string().regex(/^ui:\/\/[A-Za-z0-9._\/-]{1,200}$/),
    title: z.string().min(1).max(128),
    path: assetPathSchema,
    width: z.number().int().min(200).max(4000).optional(),
    height: z.number().int().min(200).max(4000).optional(),
  }).strict()).min(1).max(16),
}).strict()

export const marketplaceSubmissionSchema = z.object({
  id: marketplaceIdSchema,
  name: marketplaceIdSchema,
  version: marketplaceVersionSchema,
  title: z.string().min(1).max(128),
  description: z.string().min(1).max(1024),
  author: z.string().max(128).optional(),
  license: z.string().max(64).optional(),
  repository: z.string().url().max(512).optional(),
  readme: z.string().url().max(512).optional(),
  tags: z.array(z.string().min(1).max(32)).max(16).optional(),
  type: z.enum(['stdio', 'streamable_http']),
  has_ui: z.boolean().optional(),
  install: marketplaceInstallSubmissionSchema,
  ui: marketplaceUiSubmissionSchema.optional(),
  permissions: z.object({
    recommendation: z.enum(['confirm', 'always_allow']).optional(),
    note: z.string().max(512).optional(),
  }).strict().optional(),
  platforms: z.array(z.enum(['windows', 'darwin', 'linux'])).max(3).optional(),
  requirements: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
  files: z.array(marketplaceAssetSubmissionSchema).min(1).max(200),
}).strict().superRefine((input, ctx) => {
  if (input.type !== input.install.type) {
    ctx.addIssue({ code: 'custom', message: 'type and install.type must match' })
  }
  const paths = new Set(input.files.map(file => file.path))
  if (paths.size !== input.files.length) {
    ctx.addIssue({ code: 'custom', message: 'duplicate asset path' })
  }
  for (const resource of input.ui?.resources ?? []) {
    // 面板 HTML 必须同时登记进 files，否则装到本机后读不到。
    if (!paths.has(resource.path)) {
      ctx.addIssue({ code: 'custom', message: `ui resource path not in files: ${resource.path}` })
    }
  }
  if (input.has_ui === true && !input.ui) {
    ctx.addIssue({ code: 'custom', message: 'has_ui requires a ui declaration' })
  }
})

export type MarketplaceSubmission = z.infer<typeof marketplaceSubmissionSchema>
export type MarketplaceAssetSubmission = z.infer<typeof marketplaceAssetSubmissionSchema>

export const marketplaceReviewSchema = z.object({
  decision: z.enum(['publish', 'reject']),
  reason: z.string().max(512).optional(),
}).strict()

export const marketplaceTakedownSchema = z.object({
  reason: z.string().min(1).max(512),
  version: marketplaceVersionSchema.optional(),
  allVersions: z.boolean().optional(),
}).strict().refine(value => Boolean(value.version || value.allVersions), {
  message: 'version or allVersions is required',
})

/** 公开索引条目：桌面 MarketplaceView 按这些字段渲染卡片。 */
export interface MarketplacePublicEntry {
  id: string
  name: string
  version: string
  title: string
  description: string
  author?: string
  tags?: string[]
  type: string
  has_ui: boolean
  entry: string
}

export interface MarketplacePublicIndex {
  marketplace: 'crane'
  version: number
  updated_at: string
  description: string
  extensions: MarketplacePublicEntry[]
}

export interface MarketplaceRevokedVersion {
  id: string
  version: string
}
