import { app, safeStorage } from 'electron';
import path from 'node:path';

import { ACCOUNT_PROVIDER_NAME } from './accountProvider';
import { parseWalletBalance, parseWalletCurrency, registerAccount } from './remote-host/accountAuth';
import type { RemoteHostConfig } from './remote-host/config';
import { normalizeBaseUrl } from './remote-host/config';
import { RemoteHostService, type RemoteHostStatus } from './remote-host/hostService';
import { correlationRef, createConsoleLogger, type RemoteHostLogger } from './remote-host/logger';
import { RemoteServerApi, ServerApiError } from './remote-host/serverApi';
import { EncryptedFileSecretStore, type SecretCipher } from './remote-host/secrets';
import type { RemoteHostSettings } from './utils/settings';

export interface RemoteHostConfigurePatch {
  enabled?: boolean;
  baseUrl?: string;
  deviceName?: string;
  workspaceRoots?: string[];
}

export interface RemoteHostLoginInput {
  baseUrl: string;
  email: string;
  password: string;
  deviceName: string;
  workspaceRoots: string[];
}

export interface AccountStatus {
  isLoggedIn: boolean;
  nickname?: string;
  email?: string;
  /** Yuan balance, or null when the cloud does not expose a wallet yet. */
  balance?: number | null;
  /** ISO 4217 code reported by the wallet. */
  currency?: string;
}

export interface AccountLoginInput {
  email: string;
  password: string;
  /** 'register' creates the account first; the default signs in only. */
  mode?: 'login' | 'register';
}

export const DEFAULT_REMOTE_BASE_URL = 'https://hermix.cssso.com';

/** Settings may leave baseUrl empty until the first successful sign-in. */
export function resolveAccountBaseUrl(settingsBaseUrl: string): string {
  const configured = (process.env.CRANE_REMOTE_BASE_URL ?? settingsBaseUrl ?? '').trim();
  return configured || DEFAULT_REMOTE_BASE_URL;
}

export interface RemoteHostRuntimeOptions {
  version: string;
  getSettings: () => { remoteHost: RemoteHostSettings };
  updateSettings: (patch: Partial<RemoteHostSettings>) => void;
  /** Loopback ACP URL of the running crane-engine, if any. */
  getAcpUrl: () => string | null;
  /** Fallback folders when the user has not chosen any (recent project/cwd). */
  defaultWorkspaceRoots?: () => string[];
  /** Default desktop name when settings do not specify one (OS hostname). */
  defaultDeviceName?: () => string;
  log?: RemoteHostLogger;
}

const safeStorageCipher: SecretCipher = {
  available: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plaintext) => safeStorage.encryptString(plaintext),
  decrypt: (payload) => safeStorage.decryptString(payload),
};

/**
 * Owns the Remote Host lifecycle inside the Electron main process.
 *
 * Nothing here is exposed as a data-plane API to the renderer: the renderer only
 * gets status, a minimal configuration patch and revoke.
 */
export class RemoteHostRuntime {
  private service: RemoteHostService | undefined;
  private starting: Promise<RemoteHostService | undefined> | undefined;
  private readonly log: RemoteHostLogger;
  private readonly listeners = new Set<(status: RemoteHostStatus) => void>();
  private lastStatus: RemoteHostStatus = {
    enabled: false,
    state: 'disabled',
    backend: 'crane',
    peers: [],
    updatedAt: Date.now(),
  };
  private unsubscribe: (() => void) | undefined;
  /** Account credentials entered in the UI; memory only, never persisted. */
  private bootstrap: { email: string; password: string; token?: string; name?: string } | undefined;
  private store: EncryptedFileSecretStore | undefined;
  private accountApi: RemoteServerApi | undefined;
  private readonly accountListeners = new Set<(status: AccountStatus) => void>();
  private readonly workspaceRootListeners = new Set<(roots: string[]) => void>();

  constructor(private readonly options: RemoteHostRuntimeOptions) {
    this.log = options.log ?? createConsoleLogger();
  }

  getStatus(): RemoteHostStatus {
    return this.service?.getStatus() ?? { ...this.lastStatus, peers: [...this.lastStatus.peers] };
  }

  async accountOverview(): Promise<{
    signedIn: boolean;
    email?: string;
    models?: unknown;
    usage?: unknown;
    error?: string;
  }> {
    if (this.service === undefined) return { signedIn: false };
    return this.service.accountOverview();
  }

  /**
   * 账号模型目录里与「选择模型」界面相关的元数据（免费标记、费率与上下文窗口），
   * 只读、不含 token。渲染层用它给模型行加徽章，并在选模型时显示真实上下文。
   */
  async accountModelCatalog(): Promise<{
    providerName: string;
    currency: string;
    allowPaid: boolean;
    freeQuota: { dailyTokens: number; usedTokens: number; remainingTokens: number } | null;
    wallet: { balanceMicros: number; availableMicros: number };
    items: {
      id: string;
      free: boolean;
      vendor?: string;
      contextWindow?: number;
      inputMicrosPerMillion: number;
      outputMicrosPerMillion: number;
    }[];
  } | null> {
    const session = (await this.getStore().load()).accountSession;
    if (session === undefined) return null;
    const api = this.getAccountApi();
    let catalog: unknown;
    try {
      catalog = await api.accountModels(session.token);
    } catch {
      return null;
    }
    const record =
      typeof catalog === 'object' && catalog !== null
        ? (catalog as { items?: unknown; wallet?: unknown; freeQuota?: unknown; allowPaid?: unknown })
        : {};
    const rawItems = Array.isArray(record.items) ? record.items : [];
    const num = (value: unknown) =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
    const walletRec =
      typeof record.wallet === 'object' && record.wallet !== null
        ? (record.wallet as { currency?: unknown; balanceMicros?: unknown; availableMicros?: unknown })
        : {};
    const currency = typeof walletRec.currency === 'string' ? walletRec.currency : 'CNY';
    const wallet = {
      balanceMicros: num(walletRec.balanceMicros),
      availableMicros: num(walletRec.availableMicros),
    };
    const freeQuotaRec =
      typeof record.freeQuota === 'object' && record.freeQuota !== null
        ? (record.freeQuota as { dailyTokens?: unknown; usedTokens?: unknown; remainingTokens?: unknown })
        : null;
    const freeQuota = freeQuotaRec
      ? {
          dailyTokens: num(freeQuotaRec.dailyTokens),
          usedTokens: num(freeQuotaRec.usedTokens),
          remainingTokens: num(freeQuotaRec.remainingTokens),
        }
      : null;
    const allowPaid = record.allowPaid === true;

    const items = rawItems.flatMap((item) => {
      if (typeof item !== 'object' || item === null) return [];
      const rec = item as {
        id?: unknown;
        free?: unknown;
        vendor?: unknown;
        contextWindow?: unknown;
        pricing?: { inputMicrosPerMillion?: unknown; outputMicrosPerMillion?: unknown };
      };
      if (typeof rec.id !== 'string' || rec.id.trim() === '') return [];
      const pricing = typeof rec.pricing === 'object' && rec.pricing !== null ? rec.pricing : {};
      const vendor =
        typeof rec.vendor === 'string' && rec.vendor.trim() !== '' ? rec.vendor.trim() : undefined;
      const contextWindow =
        typeof rec.contextWindow === 'number' && Number.isFinite(rec.contextWindow) && rec.contextWindow > 0
          ? Math.floor(rec.contextWindow)
          : undefined;
      return [
        {
          id: rec.id,
          free: rec.free === true,
          vendor,
          contextWindow,
          inputMicrosPerMillion: num(pricing.inputMicrosPerMillion),
          outputMicrosPerMillion: num(pricing.outputMicrosPerMillion),
        },
      ];
    });

    if (items.length === 0) return null;
    return { providerName: ACCOUNT_PROVIDER_NAME, currency, allowPaid, freeQuota, wallet, items };
  }

  /**
   * Material for the engine-side account provider. The token never leaves the
   * main process; only the engine's secret store receives it.
   */
  async accountProviderConfig(): Promise<{
    baseUrl: string;
    token: string;
    defaultModelId: string | null;
    models: string[];
    modelContextLimits: Record<string, number>;
    modelVision: Record<string, boolean>;
  } | null> {
    const session = (await this.getStore().load()).accountSession;
    if (session === undefined) return null;
    const api = this.getAccountApi();
    let catalog: unknown;
    try {
      catalog = await api.accountModels(session.token);
    } catch {
      return null;
    }
    const record =
      typeof catalog === 'object' && catalog !== null
        ? (catalog as { defaultModelId?: unknown; items?: unknown })
        : {};
    const items = Array.isArray(record.items) ? record.items : [];
    const models: string[] = [];
    // 账号网关背后是多家上游模型，引擎无法从模型名推断真实窗口；把云端声明的
    // contextWindow 一并交给引擎，否则整条 provider 都会落到 128K 兜底值。
    const modelContextLimits: Record<string, number> = {};
    // 云端能力声明里只有带 `image` 的模型才能真正看图；其余模型必须显式关掉
    // 视觉，否则引擎会把图片转成 base64 塞进一个纯文本模型的请求里。
    const modelVision: Record<string, boolean> = {};
    for (const item of items) {
      if (typeof item !== 'object' || item === null) continue;
      const id = (item as { id?: unknown }).id;
      if (typeof id !== 'string' || id.trim() === '') continue;
      models.push(id);
      const contextWindow = (item as { contextWindow?: unknown }).contextWindow;
      if (typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0) {
        modelContextLimits[id] = Math.floor(contextWindow);
      }
      const capabilities = (item as { capabilities?: unknown }).capabilities;
      modelVision[id] =
        Array.isArray(capabilities) && capabilities.some((cap) => cap === 'image');
    }
    if (models.length === 0) return null;
    return {
      baseUrl: api.baseUrl,
      token: session.token,
      defaultModelId: typeof record.defaultModelId === 'string' ? record.defaultModelId : null,
      models,
      modelContextLimits,
      modelVision,
    };
  }

  subscribeAccount(listener: (status: AccountStatus) => void): () => void {
    this.accountListeners.add(listener);
    return () => this.accountListeners.delete(listener);
  }

  /**
   * Main-process-only access to the account bearer, for first-party cloud
   * calls such as marketplace submissions. Never exposed to the renderer.
   */
  async accountCloudToken(): Promise<string | undefined> {
    const session = (await this.getStore().load()).accountSession;
    return session?.token;
  }


  /** Login state exposed to the renderer: never includes tokens. */
  async accountStatus(): Promise<AccountStatus> {
    const secrets = await this.getStore().load();
    const session = secrets.accountSession;
    if (session === undefined) return { isLoggedIn: false };
    const api = this.getAccountApi();
    let profile: { email?: string; name?: string } | undefined;
    let models: unknown;
    try {
      [profile, models] = await Promise.all([
        api.session(session.token),
        api.accountModels(session.token),
      ]);
    } catch (error) {
      if (
        error instanceof ServerApiError &&
        (error.status === 401 || error.status === 403 || error.code === 'AUTH_INVALID')
      ) {
        return { isLoggedIn: false };
      }
    }
    const balance = parseWalletBalance(models);
    const currency = parseWalletCurrency(models);
    const email = profile?.email ?? session.email;
    const nickname =
      profile?.name ?? session.name ?? (email ? email.split('@')[0] : 'Crane');
    return {
      isLoggedIn: true,
      nickname,
      ...(email ? { email } : {}),
      balance,
      currency,
    };
  }

  /**
   * Account login used by the sidebar. 'register' creates the account first;
   * otherwise this only signs in. A successful login enables Remote Host.
   */
  async loginAccount(input: AccountLoginInput): Promise<AccountStatus> {
    const email = input.email.trim();
    const password = input.password;
    if (email === '' || password === '') {
      throw new Error('ACCOUNT_CREDENTIALS_REQUIRED');
    }
    const settings = this.options.getSettings().remoteHost;
    const baseUrl = normalizeBaseUrl(
      resolveAccountBaseUrl(settings.baseUrl),
      process.env.CRANE_REMOTE_ALLOW_INSECURE_HTTP === '1'
    );
    const api = this.getAccountApi(baseUrl);
    const origin = process.env.CRANE_REMOTE_AUTH_ORIGIN ?? new URL(baseUrl).origin;

    // Switching accounts must not reuse the previous account's device
    // identity: the coordinator rejects the same deviceId under a new owner.
    const store = this.getStore();
    const before = await store.load();
    const previousEmail =
      before.accountSession?.email ?? before.credentials?.account ?? before.lastAccountEmail;
    const accountChanged =
      previousEmail !== undefined && previousEmail.toLowerCase() !== email.toLowerCase();
    // If the previous owner is unknown (e.g. account session was cleared but a
    // device credential/identity remains), rotate the identity rather than risk
    // registering an existing deviceId under a different account.
    const unknownPrevious =
      previousEmail === undefined &&
      (before.identity !== undefined || before.credentials !== undefined);
    if (accountChanged || unknownPrevious) {
      if (this.service !== undefined) {
        await this.service.revoke().catch(() => undefined);
        await this.stopService('account switch');
      } else {
        if (before.credentials !== undefined) {
          await api.revokeSelf(before.credentials.accessToken).catch(() => undefined);
        }
        await store.save({
          ...before,
          identity: undefined,
          credentials: undefined,
          accountSession: undefined,
        });
      }
    }

    const signIn =
      input.mode === 'register'
        ? await registerAccount(api, email, password, origin)
        : await api.signIn(email, password, origin);
    this.bootstrap = { email, password, token: signIn.token, name: signIn.name };
    this.options.updateSettings({ enabled: true, baseUrl });
    // Persist the account session even if the Host cannot start yet, so the
    // sidebar reflects a successful login immediately.
    const secrets = await store.load();
    await store.save({
      ...secrets,
      accountSession: {
        token: signIn.token,
        savedAt: Date.now(),
        ...(signIn.account ?? email ? { email: signIn.account ?? email } : {}),
        ...(signIn.name ? { name: signIn.name } : {}),
      },
    });
    if (this.service !== undefined) {
      await this.service.clearCredentials().catch(() => undefined);
    }
    await this.restart();
    const status = await this.accountStatus();
    this.emitAccount(status);
    return status;
  }

  /** Clears the account session and disconnects the Remote Host. */
  async logoutAccount(): Promise<AccountStatus> {
    this.bootstrap = undefined;
    const store = this.getStore();
    const before = await store.load();
    const lastEmail =
      before.accountSession?.email ?? before.credentials?.account ?? before.lastAccountEmail;
    const service = this.service;
    if (service !== undefined) {
      // Sign-out clears credentials but keeps the Noise identity, so re-login
      // under the same account reuses this device instead of adding a record.
      await service.logoutLocal().catch(() => undefined);
      await this.stopService('logout');
    }
    const secrets = await store.load();
    await store.save({
      ...secrets,
      // The stopped service must not erase the Noise identity; keeping it lets
      // a later same-account login reuse this device record.
      identity: before.identity ?? secrets.identity,
      credentials: undefined,
      accountSession: undefined,
      ...(lastEmail ? { lastAccountEmail: lastEmail } : {}),
    });
    this.options.updateSettings({ enabled: false });
    const status = { isLoggedIn: false } satisfies AccountStatus;
    this.emitAccount(status);
    return status;
  }

  private getStore(): EncryptedFileSecretStore {
    this.store ??= new EncryptedFileSecretStore(app.getPath('userData'), safeStorageCipher);
    return this.store;
  }

  private getAccountApi(baseUrl?: string): RemoteServerApi {
    const configured = (
      baseUrl ??
      process.env.CRANE_REMOTE_BASE_URL ??
      this.options.getSettings().remoteHost.baseUrl ??
      'https://hermix.cssso.com'
    ).trim();
    let normalized = 'https://hermix.cssso.com';
    try {
      normalized = normalizeBaseUrl(
        configured || 'https://hermix.cssso.com',
        process.env.CRANE_REMOTE_ALLOW_INSECURE_HTTP === '1'
      );
    } catch {
      // Invalid stored URL: fall back to the production endpoint for account
      // calls; the Remote Host itself still reports the configuration error.
    }
    if (this.accountApi === undefined || this.accountApi.baseUrl !== normalized) {
      this.accountApi = new RemoteServerApi(normalized);
    }
    return this.accountApi;
  }

  private emitAccount(status: AccountStatus): void {
    for (const listener of this.accountListeners) {
      try {
        listener(status);
      } catch {
        // Account listeners must not break the runtime.
      }
    }
  }

  subscribe(listener: (status: RemoteHostStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Current allowlisted workspace roots, in persistence order. */
  workspaceRoots(): string[] {
    return this.resolveRoots();
  }

  /**
   * Subscribes to workspace-root changes made from a Remote Client, so the
   * desktop settings page can show a folder the phone just added.
   */
  subscribeWorkspaceRoots(listener: (roots: string[]) => void): () => void {
    this.workspaceRootListeners.add(listener);
    return () => this.workspaceRootListeners.delete(listener);
  }

  /**
   * Starts, stops or leaves the host alone according to persisted settings and
   * environment overrides. Safe to call repeatedly (for example after the
   * engine lease becomes available).
   */
  async reconcile(): Promise<void> {
    const resolved = this.resolveConfig();
    if (resolved.kind === 'disabled') {
      await this.stopService('disabled');
      return;
    }
    if (resolved.kind === 'invalid') {
      // Never silently fall back to a permissive default (e.g. home dir).
      await this.stopService('invalid');
      this.lastStatus = {
        enabled: true,
        state: 'error',
        backend: 'crane',
        peers: [],
        lastErrorCode: resolved.code,
        updatedAt: Date.now(),
      };
      this.emit(this.lastStatus);
      return;
    }
    if (this.service !== undefined) return;
    if (this.starting !== undefined) {
      await this.starting.catch(() => undefined);
      return;
    }
    this.starting = this.start(resolved.config);
    await this.starting;
    this.starting = undefined;
  }

  async configure(patch: RemoteHostConfigurePatch): Promise<RemoteHostStatus> {
    this.options.updateSettings({
      ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
      ...(patch.baseUrl === undefined ? {} : { baseUrl: patch.baseUrl.trim() }),
      ...(patch.deviceName === undefined ? {} : { deviceName: patch.deviceName.trim() }),
      ...(patch.workspaceRoots === undefined
        ? {}
        : { workspaceRoots: patch.workspaceRoots.map((root) => root.trim()).filter(Boolean) }),
    });
    await this.restart();
    return this.getStatus();
  }

  async restart(): Promise<RemoteHostStatus> {
    await this.stopService('restarting');
    await this.reconcile();
    return this.getStatus();
  }

  /**
   * Account sign-in from the desktop UI. The password stays in memory only and
   * is used to obtain a Better Auth Bearer for device registration; the issued
   * device credentials are persisted by the Host secret store.
   */
  async login(input: RemoteHostLoginInput): Promise<RemoteHostStatus> {
    const email = input.email.trim();
    const baseUrl = input.baseUrl.trim();
    if (email === '' || input.password === '') {
      this.lastStatus = {
        ...this.lastStatus,
        enabled: true,
        state: 'auth-required',
        lastErrorCode: 'ACCOUNT_CREDENTIALS_REQUIRED',
        updatedAt: Date.now(),
      };
      this.emit(this.lastStatus);
      return this.getStatus();
    }
    this.bootstrap = { email, password: input.password };
    this.options.updateSettings({
      enabled: true,
      baseUrl,
      deviceName: input.deviceName.trim() || 'Crane Desktop',
      workspaceRoots: input.workspaceRoots.map((root) => root.trim()).filter(Boolean),
    });
    if (this.service !== undefined) {
      // A fresh sign-in is an explicit re-authorization boundary: discard the
      // old device token pair and let the new account bootstrap re-register.
      await this.service.clearCredentials().catch(() => undefined);
    }
    await this.restart();
    return this.getStatus();
  }

  async revoke(): Promise<RemoteHostStatus> {
    this.bootstrap = undefined;
    if (this.service !== undefined) {
      await this.service.revoke();
      this.lastStatus = this.service.getStatus();
    }
    return this.getStatus();
  }

  async stop(): Promise<void> {
    await this.stopService('stopped');
  }

  private async stopService(_reason: string): Promise<void> {
    if (this.service === undefined) return;
    const service = this.service;
    this.service = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    await service.stop().catch((error) => {
      this.log.warn('remote host stop failed', {
        code: error instanceof Error ? 'STOP_FAILED' : 'UNKNOWN',
      });
    });
    this.lastStatus = {
      enabled: false,
      state: 'disabled',
      backend: 'crane',
      peers: [],
      updatedAt: Date.now(),
    };
    this.emit(this.lastStatus);
  }

  private async start(config: RemoteHostConfig): Promise<RemoteHostService | undefined> {
    try {
      const secrets = this.getStore();
      const service = await RemoteHostService.create({
        config,
        secrets,
        log: this.log,
        version: this.options.version,
        reconnectMaxDelayMs: 30_000,
        resolveAcpUrl: async () => this.options.getAcpUrl() ?? undefined,
        onWorkspaceRootAdded: async (root) => this.persistWorkspaceRoot(root),
      });
      this.service = service;
      this.unsubscribe = service.subscribe((status) => {
        this.lastStatus = status;
        this.emit(status);
      });
      await service.start();
      this.lastStatus = service.getStatus();
      this.emit(this.lastStatus);
      this.log.info('remote host started', {
        backend: 'crane',
        device: correlationRef(this.lastStatus.device?.deviceId),
      });
      return service;
    } catch (error) {
      this.lastStatus = {
        enabled: config.enabled,
        state: error instanceof Error && /AUTH|authorization|credential/i.test(error.message)
          ? 'auth-required'
          : 'error',
        backend: 'crane',
        peers: [],
        lastErrorCode: classifyStartError(error),
        updatedAt: Date.now(),
      };
      this.emit(this.lastStatus);
      this.log.warn('remote host failed to start', { code: this.lastStatus.lastErrorCode });
      return undefined;
    }
  }

  private resolveConfig():
    | { kind: 'disabled' }
    | { kind: 'invalid'; code: string }
    | { kind: 'config'; config: RemoteHostConfig } {
    const settings = this.options.getSettings().remoteHost;
    const baseUrl = (process.env.CRANE_REMOTE_BASE_URL ?? settings.baseUrl ?? '').trim();
    const enabled = process.env.CRANE_REMOTE_ENABLED === '1' ? true : settings.enabled;
    if (!enabled) return { kind: 'disabled' };
    if (baseUrl.length === 0) return { kind: 'invalid', code: 'REMOTE_BASE_URL_MISSING' };
    const roots = this.resolveRoots();
    if (roots.length === 0) {
      return { kind: 'invalid', code: 'REMOTE_WORKSPACE_ROOTS_MISSING' };
    }
    const deviceName =
      settings.deviceName && settings.deviceName !== 'Crane Desktop'
        ? settings.deviceName
        : (this.options.defaultDeviceName?.() ?? settings.deviceName) || 'Crane Desktop';
    const accountAccessToken = this.bootstrap?.token ?? process.env.CRANE_REMOTE_ACCOUNT_TOKEN;
    const accountEmail = this.bootstrap?.email ?? process.env.CRANE_REMOTE_ACCOUNT_EMAIL;
    const accountPassword = this.bootstrap?.password ?? process.env.CRANE_REMOTE_ACCOUNT_PASSWORD;
    return {
      kind: 'config',
      config: {
        enabled: true,
        baseUrl,
        deviceName,
        workspaceRoots: roots,
        ...(accountAccessToken ? { accountAccessToken } : {}),
        ...(accountEmail ? { accountEmail } : {}),
        ...(accountPassword ? { accountPassword } : {}),
        ...(process.env.CRANE_REMOTE_AUTH_ORIGIN
          ? { authOrigin: process.env.CRANE_REMOTE_AUTH_ORIGIN }
          : {}),
        ...(process.env.CRANE_REMOTE_ALLOW_INSECURE_HTTP === '1'
          ? { allowInsecureHttp: true }
          : {}),
      },
    };
  }

  private emit(status: RemoteHostStatus): void {
    for (const listener of this.listeners) {
      try {
        listener(status);
      } catch {
        // Status listeners must never break the host.
      }
    }
  }

  /**
   * Persists a workspace root added from a Remote Client.
   *
   * The configured roots are the baseline; the new folder is appended. When the
   * user never chose a root, the fallback default roots are materialised into
   * settings so the phone's folder does not replace them.
   */
  private async persistWorkspaceRoot(root: string): Promise<void> {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const candidate of [...this.resolveRoots(), root]) {
      const trimmed = candidate.trim();
      if (trimmed === '') continue;
      const key = pathKey(trimmed);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(trimmed);
    }
    this.options.updateSettings({ workspaceRoots: merged });
    this.emitWorkspaceRoots(merged);
  }

  /** Settings roots, or the desktop's fallback when none are configured. */
  private resolveRoots(): string[] {
    const settings = this.options.getSettings().remoteHost;
    if (settings.workspaceRoots.length > 0) return [...settings.workspaceRoots];
    return this.options.defaultWorkspaceRoots?.() ?? [];
  }

  private emitWorkspaceRoots(roots: string[]): void {
    for (const listener of this.workspaceRootListeners) {
      try {
        listener([...roots]);
      } catch {
        // Workspace listeners must never break the host.
      }
    }
  }
}

function pathKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function classifyStartError(error: unknown): string {
  if (error instanceof Error) {
    if (/secure storage/i.test(error.message)) return 'SECURE_STORAGE_UNAVAILABLE';
    if (/workspace root/i.test(error.message)) return 'WORKSPACE_ROOTS_INVALID';
    if (/REMOTE_BASE_URL|Base URL|URL/i.test(error.message)) return 'REMOTE_BASE_URL_INVALID';
  }
  return 'START_FAILED';
}
