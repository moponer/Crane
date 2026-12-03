import path from 'node:path';

export interface ProvisionedDevice {
  deviceId: string;
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
  account?: string;
}

export interface RemoteHostConfig {
  enabled: boolean;
  /** Remote coordinator base URL, for example `https://remote.example.com`. */
  baseUrl: string;
  /** Human readable host name shown to the account's other devices. */
  deviceName: string;
  /** Absolute directories that may be addressed by a Remote Client. */
  workspaceRoots: string[];
  /**
   * One-shot account Bearer token used only to bootstrap host registration.
   * Once device credentials exist this value is ignored and should be removed.
   */
  accountAccessToken?: string;
  /** Optional Better Auth credentials for bootstrap registration (env only). */
  accountEmail?: string;
  accountPassword?: string;
  /** Trusted `Origin` sent only to `/api/auth/*` (Crane web origin). */
  authOrigin?: string;
  /** Optional pre-issued device credentials (tests and managed deployments). */
  provisionedDevice?: ProvisionedDevice;
  /** Permit plain `http://`/`ws://` only for loopback development endpoints. */
  allowInsecureHttp?: boolean;
}

export class RemoteHostConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RemoteHostConfigError';
  }
}

export function normalizeBaseUrl(value: string, allowInsecureHttp = false): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new RemoteHostConfigError('REMOTE_BASE_URL is not a valid URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new RemoteHostConfigError('REMOTE_BASE_URL must use https (or loopback http for tests).');
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new RemoteHostConfigError('REMOTE_BASE_URL must not contain credentials, query or fragment.');
  }
  if (url.protocol === 'http:' && (!allowInsecureHttp || !isLoopback(url.hostname))) {
    throw new RemoteHostConfigError(
      'Plain http is only allowed for a loopback Remote endpoint with allowInsecureHttp.'
    );
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${pathname}`;
}

export function controlSocketUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/ws/v1/connect`;
  return url.toString();
}

export function validateConfig(config: RemoteHostConfig): RemoteHostConfig {
  const baseUrl = normalizeBaseUrl(config.baseUrl, config.allowInsecureHttp === true);
  const deviceName = (config.deviceName ?? '').trim();
  if (deviceName.length === 0 || Buffer.byteLength(deviceName, 'utf8') > 128) {
    throw new RemoteHostConfigError('The Remote Host device name must be 1-128 UTF-8 bytes.');
  }
  const roots = (config.workspaceRoots ?? []).map((root) => path.resolve(root.trim()));
  if (roots.length === 0) {
    throw new RemoteHostConfigError('At least one allowed workspace root is required.');
  }
  if (roots.some((root) => !path.isAbsolute(root))) {
    throw new RemoteHostConfigError('Remote workspace roots must be absolute paths.');
  }
  return {
    enabled: config.enabled === true,
    baseUrl,
    deviceName,
    workspaceRoots: roots,
    ...(config.accountAccessToken ? { accountAccessToken: config.accountAccessToken } : {}),
    ...(config.accountEmail ? { accountEmail: config.accountEmail } : {}),
    ...(config.accountPassword ? { accountPassword: config.accountPassword } : {}),
    ...(config.authOrigin ? { authOrigin: config.authOrigin } : {}),
    ...(config.provisionedDevice ? { provisionedDevice: config.provisionedDevice } : {}),
    ...(config.allowInsecureHttp === true ? { allowInsecureHttp: true } : {}),
  };
}

function isLoopback(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost';
}
