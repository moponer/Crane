export class RemoteRpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly details?: unknown
  ) {
    super(message);
    this.name = 'RemoteRpcError';
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new RemoteRpcError('INVALID_MESSAGE', message);
  return value;
}

export function optionalString(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;
}

export function requireString(value: unknown, max: number, message: string): string {
  const parsed = optionalString(value, max);
  if (parsed === undefined) throw new RemoteRpcError('INVALID_MESSAGE', message);
  return parsed;
}

export function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

export function optionalInteger(value: unknown, minimum: number, maximum: number): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum
    ? value
    : undefined;
}

/** Keeps ACP error codes visible without leaking stack traces or paths. */
export function errorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code)) {
    return error.code;
  }
  if (error instanceof Error) {
    const code = /\b([A-Z][A-Z0-9_]{3,63})\b/.exec(error.message);
    if (code) return code[1];
  }
  return 'ACP_ERROR';
}
