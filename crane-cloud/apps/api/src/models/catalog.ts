import { readFileSync } from 'node:fs'
import { z } from 'zod'

export const modelDefinitionSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9._-]{0,63}$/),
  name: z.string().min(1).max(128),
  providerModel: z.string().min(1).max(256),
  /** 上游厂商展示名（如 DeepSeek / 智谱 / OpenCode Zen），给客户端区分同名模型用。 */
  vendor: z.string().min(1).max(64).optional(),
  description: z.string().max(512).optional(),
  enabled: z.boolean().default(true),
  free: z.boolean().default(true),
  contextWindow: z.number().int().positive().max(10000000).optional(),
  capabilities: z.array(z.enum(['text', 'image', 'reasoning', 'tools'])).max(8).default(['text']),
  inputPriceMicrosPerMillion: z.number().int().nonnegative().max(1000000000).default(0),
  outputPriceMicrosPerMillion: z.number().int().nonnegative().max(1000000000).default(0),
  sortOrder: z.number().int().min(0).max(10000).default(0),
}).strict()

export const modelCatalogSchema = z.array(modelDefinitionSchema).max(128).superRefine((items, ctx) => {
  const ids = new Set<string>()
  for (const item of items) {
    if (ids.has(item.id)) ctx.addIssue({ code: 'custom', message: `Duplicate model id: ${item.id}` })
    ids.add(item.id)
  }
})

export type ModelDefinition = z.infer<typeof modelDefinitionSchema>

export function loadModelCatalog(file: string | undefined): ModelDefinition[] {
  if (!file) return []
  return modelCatalogSchema.parse(JSON.parse(readFileSync(file, 'utf8'))).sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
}
