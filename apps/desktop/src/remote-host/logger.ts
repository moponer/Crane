import { createHash } from 'node:crypto';

export type RemoteHostLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface RemoteHostLogger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/**
 * Log fields that are safe to persist. Everything else is dropped: tokens,
 * private keys, prompts, source/tool output and absolute workspace paths must
 * never reach a log sink.
 */
const SAFE_FIELDS = new Set([
  'code',
  'method',
  'event',
  'transport',
  'status',
  'retryable',
  'count',
  'attempt',
  'durationMs',
  'reason',
  'decision',
  'backend',
  'version',
  'connection',
  'peer',
  'session',
  'stream',
  'bytes',
  'frames',
  'pid',
]);

const SAFE_TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/;

/** Stable short correlation id that reveals nothing about the original value. */
export function correlationRef(value: string | undefined): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return createHash('sha256').update(value).digest('hex').slice(0, 8);
}

export function createConsoleLogger(
  sink: Pick<typeof console, 'debug' | 'info' | 'warn' | 'error'> = console
): RemoteHostLogger {
  return createLogger((level, message, fields) => {
    const payload = Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : '';
    sink[level](`[remote-host] ${message}${payload}`);
  });
}

export function createLogger(
  write: (level: RemoteHostLogLevel, message: string, fields: Record<string, unknown>) => void
): RemoteHostLogger {
  const emit = (level: RemoteHostLogLevel, message: string, fields?: Record<string, unknown>) => {
    write(level, sanitizeMessage(message), sanitizeFields(fields));
  };
  return {
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
  };
}

export const noopLogger: RemoteHostLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function sanitizeMessage(message: string): string {
  return message.replace(/[\r\n\t]+/g, ' ').slice(0, 160);
}

function sanitizeFields(fields: Record<string, unknown> | undefined): Record<string, unknown> {
  if (fields === undefined) return {};
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!SAFE_FIELDS.has(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) {
      result[key] = value;
      continue;
    }
    if (typeof value === 'boolean') {
      result[key] = value;
      continue;
    }
    if (typeof value === 'string' && SAFE_TOKEN.test(value)) {
      result[key] = value;
      continue;
    }
  }
  return result;
}
