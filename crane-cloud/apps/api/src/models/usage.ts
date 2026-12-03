import type { Usage } from './service.js'

export function usageFromJson(value: any): Usage | undefined {
  const usage = value?.usage
  if (!usage || typeof usage !== 'object') return undefined
  const promptTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0)
  const completionTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0)
  const cachedTokens = Number(usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens ?? 0)
  return {
    promptTokens,
    completionTokens,
    cachedTokens,
    totalTokens: Number(usage.total_tokens ?? promptTokens + completionTokens),
  }
}

export class SseUsageParser {
  private buffer = ''
  usage: Usage | undefined

  push(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8')
    const events = this.buffer.split(/\r?\n\r?\n/)
    this.buffer = events.pop() ?? ''
    if (this.buffer.length > 1024 * 1024) this.buffer = this.buffer.slice(-1024 * 1024)
    for (const event of events) {
      const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')
      if (!data || data === '[DONE]') continue
      try {
        this.usage = usageFromJson(JSON.parse(data)) ?? this.usage
      } catch {
        // Non-JSON SSE comments/events are forwarded untouched.
      }
    }
  }

  finish(): void {
    this.push(Buffer.from('\n\n'))
  }
}
