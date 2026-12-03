import { describe, expect, it } from 'vitest';

import type { RemoteHostConfig } from '../config';
import { CredentialManager, RemoteAuthRequiredError } from '../credentials';
import { noopLogger } from '../logger';
import { MemorySecretStore, createIdentity, type RemoteHostSecrets } from '../secrets';
import { RemoteServerApi, ServerApiError } from '../serverApi';

const far = Date.now() + 86_400_000;

function config(overrides: Partial<RemoteHostConfig> = {}): RemoteHostConfig {
  return {
    enabled: true,
    baseUrl: 'https://hermix.cssso.com',
    deviceName: 'test-host',
    workspaceRoots: ['C:\\work'],
    accountAccessToken: 'account-token-value',
    ...overrides,
  } as RemoteHostConfig;
}

async function setup(secrets: RemoteHostSecrets) {
  const store = new MemorySecretStore();
  await store.save(secrets);
  const calls: string[] = [];
  const api = {
    setAccessToken: () => undefined,
    refresh: async () => {
      calls.push('refresh');
      throw new ServerApiError('NOT_FOUND', 'no refresh route', 404, false);
    },
    register: async () => {
      calls.push('register');
      return {
        deviceId: secrets.identity!.deviceId,
        accessToken: 'fresh-access-token',
        accessTokenExpiresAt: far,
        refreshToken: 'fresh-refresh-token',
        refreshTokenExpiresAt: far,
      };
    },
    signIn: async () => {
      calls.push('signIn');
      return { token: 'account-token-from-signin' };
    },
    revokeSelf: async () => undefined,
  } as unknown as RemoteServerApi;
  const manager = await CredentialManager.create(store, api, noopLogger, '1.0.0');
  return { store, calls, manager };
}

function secretsWithIdentity(overrides: Partial<NonNullable<RemoteHostSecrets['credentials']>> = {}) {
  const identity = createIdentity();
  return {
    identity,
    secrets: {
      v: 1 as const,
      identity,
      credentials: {
        deviceId: identity.deviceId,
        accessToken: 'expired-access-token',
        accessTokenExpiresAt: 0,
        refreshToken: 'refresh-token-value',
        refreshTokenExpiresAt: far,
        ...overrides,
      },
      pinnedPeers: [],
    },
  };
}

describe('CredentialManager production compatibility', () => {
  it('re-registers the same identity when the deployed coordinator has no refresh route', async () => {
    const { identity, secrets } = secretsWithIdentity();
    const { store, calls, manager } = await setup(secrets);
    const result = await manager.refresh(config(), 'expired-access-token');
    expect(result.accessToken).toBe('fresh-access-token');
    expect(calls).toEqual(['refresh', 'register']);
    const stored = await store.load();
    expect(stored.identity?.deviceId).toBe(identity.deviceId);
    expect(stored.credentials?.accessToken).toBe('fresh-access-token');
  });

  it('falls back to account bootstrap when the refresh token has expired', async () => {
    const { identity, secrets } = secretsWithIdentity({ refreshTokenExpiresAt: 0 });
    const { store, calls, manager } = await setup(secrets);
    const result = await manager.ensure(config(), identity);
    expect(result.accessToken).toBe('fresh-access-token');
    expect(calls).toEqual(['register']);
    expect((await store.load()).credentials?.accessToken).toBe('fresh-access-token');
  });

  it('uses Better Auth sign-in for the fallback and never persists the password', async () => {
    const { secrets } = secretsWithIdentity();
    const { store, manager } = await setup(secrets);
    const result = await manager.refresh(
      config({ accountAccessToken: undefined, accountEmail: 'e2e@example.com', accountPassword: 'secret-password' }),
      'expired-access-token'
    );
    expect(result.accessToken).toBe('fresh-access-token');
    const raw = JSON.stringify(await store.load());
    expect(raw).not.toContain('secret-password');
    expect(raw).not.toContain('e2e@example.com');
  });

  it('fails closed without bootstrap credentials', async () => {
    const { secrets } = secretsWithIdentity();
    const { manager, calls } = await setup(secrets);
    await expect(
      manager.refresh(config({ accountAccessToken: undefined }), 'expired-access-token')
    ).rejects.toBeInstanceOf(RemoteAuthRequiredError);
    expect(calls).toEqual(['refresh']);
  });

  it('never re-registers a revoked device', async () => {
    const { secrets } = secretsWithIdentity();
    const store = new MemorySecretStore();
    await store.save(secrets);
    let registered = false;
    const api = {
      setAccessToken: () => undefined,
      refresh: async () => {
        throw new ServerApiError('DEVICE_REVOKED', 'revoked', 403, false);
      },
      register: async () => {
        registered = true;
        throw new Error('must not register');
      },
      signIn: async () => ({ token: 'x' }),
      revokeSelf: async () => undefined,
    } as unknown as RemoteServerApi;
    const manager = await CredentialManager.create(store, api, noopLogger, '1.0.0');
    await expect(manager.refresh(config(), 'expired-access-token')).rejects.toBeInstanceOf(
      RemoteAuthRequiredError
    );
    expect(registered).toBe(false);
    expect((await store.load()).credentials).toBeUndefined();
  });
});
