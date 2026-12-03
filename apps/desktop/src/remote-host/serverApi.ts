import {
  deviceRefreshRequestSchema,
  deviceTokenPairSchema,
  hostDeviceDescriptorSchema,
  type DeviceTokenPair,
} from './vendor/dsh-protocol/index';
import { z } from 'zod';

import type { ProvisionedDevice } from './config';

export class ServerApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | undefined,
    readonly retryable: boolean
  ) {
    super(message);
    this.name = 'ServerApiError';
  }
}

export interface AuthorizedPeerDevice {
  deviceId: string;
  name: string;
  role: 'host' | 'client';
  platform: string;
  identityKey: string;
  /**
   * Present on upstream `ds-harness-remote` servers. Crane Cloud's descriptor
   * does not include it, so it is optional and only used as pin metadata.
   */
  membershipId?: string;
}

const authorizedPeerSchema = z
  .object({
    deviceId: z.string().min(1).max(64),
    name: z.string().min(1),
    role: z.enum(['host', 'client']),
    platform: z.string().min(1).max(64),
    identityKey: z.string().min(1).max(64),
    membershipId: z.string().min(1).optional(),
  })
  .passthrough();

const errorEnvelopeSchema = z
  .object({
    error: z
      .object({
        code: z.string().min(1),
        message: z.string(),
        retryable: z.boolean().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const signInResponseSchema = z
  .object({
    token: z.string().min(16).max(8192),
    user: z
      .object({
        email: z.string().min(1).max(254).optional(),
        name: z.string().min(1).max(128).optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const AUTHORIZATION_CODES = new Set([
  'ACCOUNT_AUTH_REQUIRED',
  'AUTH_INVALID',
  'AUTH_REQUIRED',
  'TOKEN_EXPIRED',
  'DEVICE_REVOKED',
  'DEVICE_OWNERSHIP_REQUIRED',
]);

export interface RegisterDeviceInput {
  deviceId: string;
  name: string;
  identityKey: string;
  clientVersion: string;
  harnessVersion?: string;
}

/**
 * Minimal Remote coordinator REST client. Only the endpoints Crane needs for a
 * host are implemented; everything else stays the coordinator's business.
 */
export class RemoteServerApi {
  constructor(
    readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  async register(
    device: RegisterDeviceInput,
    accountAccessToken: string
  ): Promise<ProvisionedDevice> {
    const descriptor = hostDeviceDescriptorSchema.parse({
      deviceId: device.deviceId,
      name: device.name,
      role: 'host',
      platform: process.platform,
      identityKey: device.identityKey,
      clientVersion: device.clientVersion,
      ...(device.harnessVersion ? { harnessVersion: device.harnessVersion } : {}),
    });
    const result = await this.request('/api/v1/devices/register', {
      method: 'POST',
      bearer: accountAccessToken,
      body: { v: 1, device: descriptor },
    });
    return toProvisioned(device.deviceId, result);
  }

  /**
   * Better Auth sign-in used only when no account Bearer was supplied.
   * `/api/auth/*` validates a trusted Origin; the device APIs and the
   * control WebSocket do not send it.
   */
  async signIn(
    email: string,
    password: string,
    trustedOrigin: string
  ): Promise<{ token: string; account?: string; name?: string }> {
    const result = await this.request('/api/auth/sign-in/email', {
      method: 'POST',
      body: { email, password },
      origin: trustedOrigin,
    });
    const parsed = signInResponseSchema.safeParse(result);
    if (!parsed.success) {
      throw new ServerApiError(
        'INVALID_MESSAGE',
        'The account sign-in response is invalid.',
        200,
        false
      );
    }
    return {
      token: parsed.data.token,
      ...(parsed.data.user?.email ? { account: parsed.data.user.email } : {}),
      ...(parsed.data.user?.name ? { name: parsed.data.user.name } : {}),
    };
  }

  /** Better Auth sign-up; the caller signs in afterwards when no token is returned. */
  async signUp(
    email: string,
    password: string,
    name: string,
    trustedOrigin: string
  ): Promise<void> {
    await this.request('/api/auth/sign-up/email', {
      method: 'POST',
      body: { email, password, name },
      origin: trustedOrigin,
    });
  }

  /** Reads the signed-in Better Auth profile; used for nickname display only. */
  async session(
    accountToken: string
  ): Promise<{ email?: string; name?: string } | undefined> {
    const result = await this.request('/api/auth/get-session', {
      method: 'GET',
      bearer: accountToken,
    });
    if (typeof result !== 'object' || result === null) return undefined;
    const user = (result as { user?: unknown }).user;
    if (typeof user !== 'object' || user === null) return undefined;
    const record = user as Record<string, unknown>;
    return {
      ...(typeof record.email === 'string' ? { email: record.email } : {}),
      ...(typeof record.name === 'string' ? { name: record.name } : {}),
    };
  }

  /**
   * Optional wallet balance. The P0 cloud may not expose `/v1/wallet`; a 404
   * means "not available" rather than an error.
   */
  async wallet(accountToken: string): Promise<number | null> {
    try {
      const result = await this.request('/v1/wallet', {
        method: 'GET',
        bearer: accountToken,
      });
      if (typeof result !== 'object' || result === null) return null;
      const value = (result as { balance?: unknown }).balance;
      const numeric =
        typeof value === 'number'
          ? value
          : typeof value === 'string' && value.trim() !== ''
            ? Number(value)
            : NaN;
      return Number.isFinite(numeric) ? numeric : null;
    } catch (error) {
      if (error instanceof ServerApiError && (error.status === 404 || error.code === 'NOT_FOUND')) {
        return null;
      }
      return null;
    }
  }

  async refresh(deviceId: string, refreshToken: string): Promise<ProvisionedDevice> {
    const body = deviceRefreshRequestSchema.parse({ deviceId, refreshToken });
    const result = await this.request('/api/v1/auth/refresh', {
      method: 'POST',
      body,
    });
    return toProvisioned(deviceId, result);
  }

  async deviceFor(peerDeviceId: string): Promise<AuthorizedPeerDevice> {
    const result = await this.request(
      `/api/v1/devices/${encodeURIComponent(peerDeviceId)}`,
      { method: 'GET', bearer: this.currentBearer }
    );
    const parsed = authorizedPeerSchema.safeParse(result);
    if (!parsed.success) {
      throw new ServerApiError('INVALID_MESSAGE', 'The Server returned an invalid peer record.', undefined, false);
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(parsed.data.identityKey)) {
      throw new ServerApiError('INVALID_MESSAGE', 'The Server returned an invalid peer identity key.', undefined, false);
    }
    return parsed.data;
  }

  async revokeSelf(accessToken: string): Promise<void> {
    await this.request('/api/v1/devices/self', { method: 'DELETE', bearer: accessToken });
  }

  /** Read-only account model catalog and free quota for the desktop UI. */
  async accountModels(accountToken: string): Promise<unknown> {
    return this.request('/v1/config/models', { method: 'GET', bearer: accountToken });
  }

  /** Recent account model usage (tokens/cost), newest first. */
  async accountUsage(accountToken: string, limit = 5): Promise<unknown> {
    return this.request(`/v1/config/models/usage?limit=${limit}`, {
      method: 'GET',
      bearer: accountToken,
    });
  }

  private currentBearer: string | undefined;

  /** The device access token used for membership-protected GETs. */
  setAccessToken(accessToken: string | undefined): void {
    this.currentBearer = accessToken;
  }

  private async request(
    path: string,
    options: {
      method: 'GET' | 'POST' | 'DELETE';
      bearer?: string;
      body?: unknown;
      /** Trusted browser Origin, required by Better Auth `/api/auth/*` POSTs. */
      origin?: string;
      signal?: AbortSignal;
    }
  ): Promise<unknown> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.bearer !== undefined) headers.Authorization = `Bearer ${options.bearer}`;
    if (options.origin !== undefined) headers.Origin = options.origin;

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: options.method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: 'error',
        cache: 'no-store',
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch {
      throw new ServerApiError('CONNECTION_FAILED', 'The Remote coordinator is unreachable.', undefined, true);
    }

    const text = await response.text().catch(() => '');
    let payload: unknown;
    if (text.length > 0) {
      try {
        payload = JSON.parse(text);
      } catch {
        if (response.ok) {
          throw new ServerApiError('INVALID_MESSAGE', 'The Remote coordinator returned invalid JSON.', response.status, false);
        }
        payload = undefined;
      }
    }

    if (!response.ok) {
      const envelope = errorEnvelopeSchema.safeParse(payload);
      const serverCode = envelope.success ? envelope.data.error.code : undefined;
      const code = classifyStatus(response.status, serverCode);
      const retryable = envelope.success
        ? envelope.data.error.retryable === true
        : code === 'REQUEST_REJECTED' ||
          response.status >= 500 ||
          response.status === 429 ||
          response.status === 408;
      throw new ServerApiError(
        code,
        envelope.success ? envelope.data.error.message : 'The Remote coordinator rejected the request.',
        response.status,
        retryable
      );
    }

    if (payload === undefined) {
      throw new ServerApiError('INVALID_MESSAGE', 'The Remote coordinator returned an empty response.', response.status, false);
    }
    return payload;
  }
}

function classifyStatus(status: number, serverCode: string | undefined): string {
  if (serverCode !== undefined) {
    if (status === 404) return serverCode;
    if (status === 401 || status === 403) {
      return AUTHORIZATION_CODES.has(serverCode) ? serverCode : 'REQUEST_REJECTED';
    }
    if (!AUTHORIZATION_CODES.has(serverCode)) return serverCode;
  }
  // A 404 without a structured error envelope usually means the deployed
  // coordinator does not implement this route at all.
  if (status === 404) return 'NOT_FOUND';
  if (status === 401 || status === 403) {
    // Protocol §8.2: an empty or unstructured 401/403 is not proof that the
    // device authorization ended. Keep credentials and retry with backoff.
    return 'REQUEST_REJECTED';
  }
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 500) return 'CONNECTION_FAILED';
  return 'INVALID_MESSAGE';
}

function toProvisioned(deviceId: string, value: unknown): ProvisionedDevice {
  try {
    const tokens: DeviceTokenPair = deviceTokenPairSchema.parse(value);
    return { deviceId, ...tokens };
  } catch {
    throw new ServerApiError(
      'INVALID_MESSAGE',
      'The Remote coordinator returned invalid device credentials.',
      200,
      false
    );
  }
}
