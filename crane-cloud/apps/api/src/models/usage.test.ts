import { describe, expect, it } from 'vitest'
import { SseUsageParser, usageFromJson } from './usage.js'

describe('model usage parsing', () => {
  it('normalizes OpenAI usage including cached tokens', () => {
    expect(usageFromJson({ usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, prompt_tokens_details: { cached_tokens: 4 } } })).toEqual({ promptTokens: 10, completionTokens: 5, cachedTokens: 4, totalTokens: 15 })
  })
  it('parses split SSE events without changing their payload', () => {
    const parser = new SseUsageParser()
    parser.push(Buffer.from('data: {"choices":[]}\n\n'))
    parser.push(Buffer.from('data: {"usage":{"prompt_to'))
    parser.push(Buffer.from('kens":8,"completion_tokens":3,"total_tokens":11}}\n\ndata: [DONE]\n\n'))
    expect(parser.usage).toEqual({ promptTokens: 8, completionTokens: 3, cachedTokens: 0, totalTokens: 11 })
  })
})
