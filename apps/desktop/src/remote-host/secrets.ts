import { promises as fs } from 'node:fs';
import path from 'node:path';

import { fromBase64Url, generateKeyPair, toBase64Url } from './vendor/dsh-crypto/index';

export interface StoredIdentity {
  deviceId: string;
  publicKey: string;
  privateKey: string;
  createdAt: number;
}

export interface StoredCredentials {
  deviceId: string;
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
  account?: string;
}

export interface PinnedPeer {
  deviceId: string;
  identityKey: string;
  membershipId: string;
  name: string;
  platform: string;
  pinnedAt: number;
}

export interface RemoteHostSecrets {
  v: 1;
  identity?: StoredIdentity;
  credentials?: StoredCredentials;
  /**
   * Better Auth account session used only for read-only account/model/usage
   * APIs. Encrypted by the same OS-protected blob; never logged.
   */
  accountSession?: { token: string; savedAt: number; email?: string; name?: string };
  /** Last signed-in email, kept after logout to decide whether to reuse identity. */
  lastAccountEmail?: string;
  pinnedPeers: PinnedPeer[];
}

export const emptySecrets = (): RemoteHostSecrets => ({ v: 1, pinnedPeers: [] });

/**
 * Persistence boundary for device private keys and Remote credentials.
 * Production wiring is `EncryptedFileSecretStore` (Electron safeStorage);
 * tests use an in-memory implementation.
 */
export interface SecretStore {
  load(): Promise<RemoteHostSecrets>;
  save(secrets: RemoteHostSecrets): Promise<void>;
  clear(): Promise<void>;
}

export class MemorySecretStore implements SecretStore {
  private value: RemoteHostSecrets = emptySecrets();

  async load(): Promise<RemoteHostSecrets> {
    return globalThis.structuredClone(this.value);
  }

  async save(secrets: RemoteHostSecrets): Promise<void> {
    this.value = globalThis.structuredClone(secrets);
  }

  async clear(): Promise<void> {
    this.value = emptySecrets();
  }
}

export interface SecretCipher {
  available(): boolean;
  encrypt(plaintext: string): Buffer;
  decrypt(payload: Buffer): string;
}

/**
 * Persists the secret document as a single OS-protected blob. When the OS
 * cannot provide encryption (for example a headless session without a keyring)
 * the store refuses to persist instead of writing plaintext keys to disk.
 */
export class EncryptedFileSecretStore implements SecretStore {
  private readonly filePath: string;

  constructor(
    userDataDir: string,
    private readonly cipher: SecretCipher
  ) {
    this.filePath = path.join(userDataDir, 'remote-host', 'secrets.bin');
  }

  async load(): Promise<RemoteHostSecrets> {
    let payload: Buffer;
    try {
      payload = await fs.readFile(this.filePath);
    } catch (error) {
      if (isNotFound(error)) return emptySecrets();
      throw error;
    }
    const parsed: unknown = JSON.parse(this.cipher.decrypt(payload));
    return parseSecrets(parsed);
  }

  async save(secrets: RemoteHostSecrets): Promise<void> {
    if (!this.cipher.available()) {
      throw new Error(
        'The operating system secure storage is unavailable; refusing to persist Remote Host secrets.'
      );
    }
    const directory = path.dirname(this.filePath);
    await fs.mkdir(directory, { recursive: true });
    const encrypted = this.cipher.encrypt(JSON.stringify(secrets));
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    await fs.writeFile(temporary, encrypted, { mode: 0o600 });
    await fs.rename(temporary, this.filePath);
  }

  async clear(): Promise<void> {
    await fs.rm(this.filePath, { force: true });
  }
}

export function createIdentity(existing?: StoredIdentity): StoredIdentity {
  if (existing !== undefined) {
    validateIdentity(existing);
    return existing;
  }
  const pair = generateKeyPair();
  return {
    deviceId: randomDeviceId(),
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    createdAt: Date.now(),
  };
}

export function validateIdentity(identity: StoredIdentity): void {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(identity.deviceId)) {
    throw new Error('Stored Remote Host device id is invalid.');
  }
  if (decodeKey(identity.publicKey) === undefined || decodeKey(identity.privateKey) === undefined) {
    throw new Error('Stored Remote Host identity key is invalid.');
  }
}

export function isIdentityKey(value: string): boolean {
  return decodeKey(value) !== undefined;
}

function decodeKey(value: string): Uint8Array | undefined {
  if (typeof value !== 'string' || value.length !== 43) return undefined;
  try {
    const bytes = fromBase64Url(value);
    if (bytes.byteLength !== 32) return undefined;
    return toBase64Url(bytes) === value ? bytes : undefined;
  } catch {
    return undefined;
  }
}

function randomDeviceId(): string {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  // Deterministic length/id shape fallback; never used as a security boundary.
  return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function parseSecrets(value: unknown): RemoteHostSecrets {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Remote Host secret document is invalid.');
  }
  const record = value as Record<string, unknown>;
  if (record.v !== 1) throw new Error('Remote Host secret document version is unsupported.');
  const secrets = emptySecrets();
  if (record.identity !== undefined) {
    if (typeof record.identity !== 'object' || record.identity === null) {
      throw new Error('Remote Host secret document identity is invalid.');
    }
    const identity = record.identity as Record<string, unknown>;
    if (
      typeof identity.deviceId !== 'string' ||
      typeof identity.publicKey !== 'string' ||
      typeof identity.privateKey !== 'string' ||
      typeof identity.createdAt !== 'number'
    ) {
      throw new Error('Remote Host secret document identity is invalid.');
    }
    const parsed: StoredIdentity = {
      deviceId: identity.deviceId,
      publicKey: identity.publicKey,
      privateKey: identity.privateKey,
      createdAt: identity.createdAt,
    };
    validateIdentity(parsed);
    secrets.identity = parsed;
  }
  if (record.credentials !== undefined) {
    const credentials = record.credentials as Record<string, unknown> | null;
    if (
      typeof credentials !== 'object' ||
      credentials === null ||
      typeof credentials.deviceId !== 'string' ||
      typeof credentials.accessToken !== 'string' ||
      typeof credentials.accessTokenExpiresAt !== 'number' ||
      typeof credentials.refreshToken !== 'string' ||
      typeof credentials.refreshTokenExpiresAt !== 'number'
    ) {
      throw new Error('Remote Host secret document credentials are invalid.');
    }
    secrets.credentials = {
      deviceId: credentials.deviceId,
      accessToken: credentials.accessToken,
      accessTokenExpiresAt: credentials.accessTokenExpiresAt,
      refreshToken: credentials.refreshToken,
      refreshTokenExpiresAt: credentials.refreshTokenExpiresAt,
      ...(typeof credentials.account === 'string' ? { account: credentials.account } : {}),
    };
  }
  if (record.accountSession !== undefined) {
    const session = record.accountSession as Record<string, unknown> | null;
    if (
      typeof session !== 'object' ||
      session === null ||
      typeof session.token !== 'string' ||
      typeof session.savedAt !== 'number'
    ) {
      throw new Error('Remote Host secret document account session is invalid.');
    }
    secrets.accountSession = {
      token: session.token,
      savedAt: session.savedAt,
      ...(typeof session.email === 'string' ? { email: session.email } : {}),
      ...(typeof session.name === 'string' ? { name: session.name } : {}),
    };
  }
  if (typeof record.lastAccountEmail === 'string') {
    secrets.lastAccountEmail = record.lastAccountEmail;
  }
  if (record.pinnedPeers !== undefined) {
    if (!Array.isArray(record.pinnedPeers)) {
      throw new Error('Remote Host secret document peers are invalid.');
    }
    for (const item of record.pinnedPeers) {
      if (typeof item !== 'object' || item === null) continue;
      const peer = item as Record<string, unknown>;
      if (
        typeof peer.deviceId !== 'string' ||
        typeof peer.identityKey !== 'string' ||
        typeof peer.membershipId !== 'string' ||
        typeof peer.name !== 'string' ||
        typeof peer.platform !== 'string'
      ) {
        continue;
      }
      secrets.pinnedPeers.push({
        deviceId: peer.deviceId,
        identityKey: peer.identityKey,
        membershipId: peer.membershipId,
        name: peer.name,
        platform: peer.platform,
        pinnedAt: typeof peer.pinnedAt === 'number' ? peer.pinnedAt : Date.now(),
      });
    }
  }
  return secrets;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}
