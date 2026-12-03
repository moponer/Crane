import type { RemoteHostConfig } from './config';
import type { RemoteHostLogger } from './logger';
import type { RemoteHostSecrets, SecretStore, StoredCredentials, StoredIdentity } from './secrets';
import { ServerApiError, type RemoteServerApi } from './serverApi';

export class RemoteAuthRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RemoteAuthRequiredError';
  }
}

/**
 * Owns the persisted device token pair.
 *
 * - refresh is single-flight and always atomically replaces both tokens
 * - a rejected access token never causes a second refresh to be discarded
 * - a revoked device clears credentials and fails closed
 */
export class CredentialManager {
  private inflight: Promise<StoredCredentials> | undefined;
  private secrets: RemoteHostSecrets;
  private readonly listeners = new Set<(credentials: StoredCredentials) => void>();

  private constructor(
    private readonly store: SecretStore,
    private readonly api: RemoteServerApi,
    initial: RemoteHostSecrets,
    private readonly log: RemoteHostLogger,
    private readonly version: string
  ) {
    this.secrets = initial;
    if (initial.credentials) api.setAccessToken(initial.credentials.accessToken);
  }

  static async create(
    store: SecretStore,
    api: RemoteServerApi,
    log: RemoteHostLogger,
    version: string
  ): Promise<CredentialManager> {
    return new CredentialManager(store, api, await store.load(), log, version);
  }

  get current(): StoredCredentials | undefined {
    return this.secrets.credentials;
  }

  onCredentials(listener: (credentials: StoredCredentials) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Returns usable credentials, registering the host when a bootstrap token or
   * pre-provisioned device is available.
   */
  async ensure(config: RemoteHostConfig, identity: StoredIdentity): Promise<StoredCredentials> {
    const existing = this.secrets.credentials;
    if (existing !== undefined && existing.deviceId !== identity.deviceId) {
      // A new identity invalidates the old device credential. Refuse to mix
      // membership from a previous identity with a new Noise key.
      await this.clear('Identity changed; previous device credential discarded.');
    }

    const current = this.secrets.credentials;
    if (current !== undefined) {
      if (current.refreshTokenExpiresAt <= Date.now()) {
        if (hasAccountBootstrap(config)) {
          return this.bootstrap(config, identity, 'refresh-token-expired');
        }
        throw new RemoteAuthRequiredError(
          'The Remote Host refresh token has expired. Re-provision the device.'
        );
      }
      // Refresh well before expiry so REST calls made while the control
      // channel is live cannot 401 in the middle of a reconnect window.
      if (current.accessTokenExpiresAt <= Date.now() + 5 * 60_000) {
        return this.refresh(config);
      }
      return current;
    }

    if (config.provisionedDevice !== undefined) {
      const provisioned = config.provisionedDevice;
      if (provisioned.deviceId !== identity.deviceId) {
        throw new RemoteAuthRequiredError(
          'Provisioned device credentials do not match this host identity.'
        );
      }
      return this.persist({
        deviceId: provisioned.deviceId,
        accessToken: provisioned.accessToken,
        accessTokenExpiresAt: provisioned.accessTokenExpiresAt,
        refreshToken: provisioned.refreshToken,
        refreshTokenExpiresAt: provisioned.refreshTokenExpiresAt,
        ...(provisioned.account ? { account: provisioned.account } : {}),
      });
    }

    return this.bootstrap(config, identity, 'initial');
  }

  /**
   * Registers this host from the account Bearer or Better Auth credentials.
   *
   * Also used when a deployed coordinator lacks `/api/v1/auth/refresh` or the
   * refresh token expired: registration is idempotent for an unchanged
   * deviceId/identity key and issues a fresh token pair.
   */
  private async bootstrap(
    config: RemoteHostConfig,
    identity: StoredIdentity,
    reason: string
  ): Promise<StoredCredentials> {
    const accountToken = config.accountAccessToken?.trim();
    if (accountToken !== undefined && accountToken !== '') {
      const registered = await this.api.register(
        {
          deviceId: identity.deviceId,
          name: config.deviceName,
          identityKey: identity.publicKey,
          clientVersion: this.version,
        },
        accountToken
      );
      this.log.info('remote host registered with the account', { reason });
      return this.persist({
        deviceId: identity.deviceId,
        accessToken: registered.accessToken,
        accessTokenExpiresAt: registered.accessTokenExpiresAt,
        refreshToken: registered.refreshToken,
        refreshTokenExpiresAt: registered.refreshTokenExpiresAt,
        ...(registered.account ? { account: registered.account } : {}),
      }, accountToken);
    }

    if (
      config.accountEmail !== undefined &&
      config.accountPassword !== undefined &&
      config.accountEmail.trim() !== '' &&
      config.accountPassword !== ''
    ) {
      // Better Auth bootstrap: the account password is never persisted; only
      // the signed-in Bearer is used once for device registration.
      const signIn = await this.api.signIn(
        config.accountEmail.trim(),
        config.accountPassword,
        config.authOrigin ?? new URL(config.baseUrl).origin
      );
      const registered = await this.api.register(
        {
          deviceId: identity.deviceId,
          name: config.deviceName,
          identityKey: identity.publicKey,
          clientVersion: this.version,
        },
        signIn.token
      );
      this.log.info('remote host registered after account sign-in', { reason });
      return this.persist({
        deviceId: identity.deviceId,
        accessToken: registered.accessToken,
        accessTokenExpiresAt: registered.accessTokenExpiresAt,
        refreshToken: registered.refreshToken,
        refreshTokenExpiresAt: registered.refreshTokenExpiresAt,
        ...(registered.account ?? signIn.account
          ? { account: registered.account ?? signIn.account }
          : {}),
      }, signIn.token, signIn.name);
    }

    throw new RemoteAuthRequiredError(
      'No Remote Host device credential or account bootstrap token is configured.'
    );
  }

  /** Forces a rotation, used after a 401/403 or before a reconnect. */
  async refresh(
    config: RemoteHostConfig,
    rejectedAccessToken?: string
  ): Promise<StoredCredentials> {
    if (this.inflight !== undefined) {
      return this.inflight;
    }
    const current = this.secrets.credentials;
    if (current === undefined) {
      throw new RemoteAuthRequiredError('Remote Host credentials are not available.');
    }
    if (rejectedAccessToken !== undefined && current.accessToken !== rejectedAccessToken) {
      // Another concurrent request already rotated the pair.
      return current;
    }

    this.inflight = (async () => {
      try {
        const refreshed = await this.api.refresh(current.deviceId, current.refreshToken);
        this.log.info('remote host device token rotated');
        return await this.persist({
          deviceId: refreshed.deviceId,
          accessToken: refreshed.accessToken,
          accessTokenExpiresAt: refreshed.accessTokenExpiresAt,
          refreshToken: refreshed.refreshToken,
          refreshTokenExpiresAt: refreshed.refreshTokenExpiresAt,
          ...(refreshed.account ? { account: refreshed.account } : current.account ? { account: current.account } : {}),
        });
      } catch (error) {
        if (error instanceof ServerApiError && isTerminalAuthError(error)) {
          await this.clear(`Remote device authorization ended (${error.code}).`);
          throw new RemoteAuthRequiredError('The Remote device authorization is no longer valid.');
        }
        if (
          error instanceof ServerApiError &&
          (error.code === 'NOT_FOUND' ||
            error.code === 'FEATURE_NOT_SUPPORTED' ||
            error.code === 'METHOD_NOT_FOUND')
        ) {
          // Observed on a deployed coordinator that predates the refresh
          // route. Registration for the same identity is idempotent.
          const identity = this.secrets.identity;
          if (identity === undefined || !hasAccountBootstrap(config)) {
            throw new RemoteAuthRequiredError(
              'The coordinator does not provide /api/v1/auth/refresh and no account bootstrap is configured.'
            );
          }
          this.log.warn('remote refresh endpoint unavailable; re-registering the device');
          return this.bootstrap(config, identity, 'refresh-endpoint-unavailable');
        }
        throw error;
      } finally {
        this.inflight = undefined;
      }
    })();
    return this.inflight;
  }

  async revoke(): Promise<void> {
    const current = this.secrets.credentials;
    try {
      if (current !== undefined) await this.api.revokeSelf(current.accessToken);
    } catch (error) {
      this.log.warn('remote device revoke request failed', {
        code: error instanceof ServerApiError ? error.code : 'UNKNOWN',
      });
    } finally {
      await this.clear('Remote device revoked locally.');
      await this.updateSecrets((secrets) => ({ ...secrets, accountSession: undefined }));
    }
  }

  async clear(reason: string): Promise<void> {
    this.api.setAccessToken(undefined);
    this.secrets = { ...this.secrets, credentials: undefined };
    await this.store.save(this.secrets);
    this.log.info('remote host credentials cleared', { reason });
  }

  async updateSecrets(
    mutator: (secrets: RemoteHostSecrets) => RemoteHostSecrets
  ): Promise<RemoteHostSecrets> {
    this.secrets = mutator(this.secrets);
    await this.store.save(this.secrets);
    return this.secrets;
  }

  get snapshot(): RemoteHostSecrets {
    return this.secrets;
  }

  get accountToken(): string | undefined {
    return this.secrets.accountSession?.token;
  }

  async clearAccountSession(): Promise<void> {
    this.secrets = { ...this.secrets, accountSession: undefined };
    await this.store.save(this.secrets);
  }

  private async persist(
    credentials: StoredCredentials,
    accountToken?: string,
    accountName?: string
  ): Promise<StoredCredentials> {
    this.api.setAccessToken(credentials.accessToken);
    const previousSession = this.secrets.accountSession;
    const email = credentials.account ?? previousSession?.email;
    const name = accountName ?? previousSession?.name;
    this.secrets = {
      ...this.secrets,
      credentials,
      ...(accountToken === undefined
        ? {}
        : {
            accountSession: {
              token: accountToken,
              savedAt: Date.now(),
              ...(email ? { email } : {}),
              ...(name ? { name } : {}),
            },
          }),
    };
    await this.store.save(this.secrets);
    for (const listener of this.listeners) {
      try {
        listener(credentials);
      } catch {
        // Listeners must not break credential rotation.
      }
    }
    return credentials;
  }
}

function hasAccountBootstrap(config: RemoteHostConfig): boolean {
  const token = config.accountAccessToken?.trim() ?? '';
  if (token !== '') return true;
  return (
    (config.accountEmail?.trim() ?? '') !== '' && (config.accountPassword ?? '') !== ''
  );
}

function isTerminalAuthError(error: ServerApiError): boolean {
  return (
    error.code === 'DEVICE_REVOKED' ||
    error.code === 'DEVICE_NOT_FOUND' ||
    error.code === 'AUTH_INVALID' ||
    error.code === 'ACCOUNT_AUTH_REQUIRED' ||
    error.code === 'DEVICE_OWNERSHIP_REQUIRED' ||
    error.code === 'PEER_IDENTITY_MISMATCH'
  );
}
