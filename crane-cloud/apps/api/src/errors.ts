import { randomUUID } from 'node:crypto'

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
    readonly retryable = false,
    /** 结构化补充信息，例如余额不足时的 requiredMicros / balanceMicros。 */
    readonly details?: Record<string, unknown>,
  ) {
    super(code)
    this.name = 'ApiError'
  }
}

export function errorBody(error: unknown): { status: number; body: unknown } {
  const apiError = error instanceof ApiError ? error : new ApiError('INTERNAL_ERROR', 500, true)
  return {
    status: apiError.status,
    body: {
      error: {
        code: apiError.code,
        message: apiError.code,
        requestId: randomUUID(),
        retryable: apiError.retryable || apiError.status >= 500,
        ...(apiError.details ? { details: apiError.details } : {}),
      },
    },
  }
}
