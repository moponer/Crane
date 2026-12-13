import {
  classifyControlClose,
  type ControlFrame,
} from './vendor/dsh-protocol/index';
import { fromBase64Url, toBase64Url } from './vendor/dsh-crypto/index';
import type { WebSocketConstructor } from '@agentclientprotocol/sdk/experimental/ws-client';

import { LoopbackAcpAgent, type AcpAgent } from './acp/agent';
import { CraneAcpHost } from './acp/host';
import {
  ControlChannel,
  ControlHandshakeError,
  type ControlChannelOptions,
  type ControlWebSocketConstructor,
} from './controlChannel';
import type { RemoteHostConfig } from './config';
import { normalizeBaseUrl, validateConfig } from './config';
import { CRANE_HOST_CAPABILITIES, HOST_LIMITS } from './constants';
import { CredentialManager, RemoteAuthRequiredError } from './credentials';
import { correlationRef, type RemoteHostLogger } from './logger';
import { RemoteRpcPeer } from './rpcPeer';
import type { PinnedPeer, SecretStore, StoredCredentials, StoredIdentity } from './secrets';
import { createIdentity } from './secrets';
import { RemoteServerApi, ServerApiError } from './serverApi';
import { SecureTunnel } from './tunnel';
import { WorkspaceAuthority } from './workspaces';

/**
 * The Cloud Relay closes a peer that sends more than 120 messages (or 16 MiB)
 * in one second, and the Noise layer splits every message into 48 KiB Relay
 * frames. Pace the frames actually put on the wire, not the ACP frames that
 * produced them: one 500 KiB tool result is eleven Relay messages.
 */
const RELAY_FRAME_BUDGET = 90;
const RELAY_BYTE_BUDGET = 4 * 1024 * 1024;

export type RemoteHostState =
  | 'disabled'
  | 'starting'
  | 'connecting'
  | 'online'
  | 'reconnecting'
  | 'auth-required'
  | 'revoked'
  | 'error';

export interface RemoteHostPeerStatus {
  peer: string;
  transport: 'Relay';
}

export interface RemoteHostStatus {
  enabled: boolean;
  state: RemoteHostState;
  backend: 'crane';
  device?: { deviceId: string; name: string; account?: string };
  peers: RemoteHostPeerStatus[];
  lastErrorCode?: string;
  updatedAt: number;
}

export interface RemoteHostServiceOptions {
  config: RemoteHostConfig;
  secrets: SecretStore;
  log: RemoteHostLogger;
  version: string;
  now?: () => number;
  /** Test seam for the Remote control transport. */
  controlWebSocket?: ControlWebSocketConstructor;
  /** Test seam: shrink the full-jitter reconnect window. */
  reconnectMaxDelayMs?: number;
  /** Test seam for the loopback ACP transport. */
  acpWebSocket?: WebSocketConstructor;
  /** Resolves the loopback ACP websocket URL. */
  resolveAcpUrl: () => Promise<string | undefined>;
  /** Test seam: replaces the loopback ACP adapter. */
  createAcpAgent?: (resolveUrl: () => Promise<string | undefined>) => Promise<AcpAgent>;
  /**
   * Called with the canonical path when a Remote Client adds a workspace, so
   * the Host can persist it. Throwing rolls the workspace back.
   */
  onWorkspaceRootAdded?: (root: string) => void | Promise<void>;
}

interface ActiveTunnel {
  tunnel: SecureTunnel;
  rpc: RemoteRpcPeer;
  peerDeviceId: string;
}

const RECONNECT_MAX_DELAY_MS = 30_000;
const HANDSHAKE_TIMEOUT_MS = 30_000;
const HELLO_TIMEOUT_MS = 10_000;

/**
 * Crane Remote Host: outbound-only control connection, one authenticated
 * Noise/Relay tunnel per Remote Client, and a loopback ACP bridge.
 */
export class RemoteHostService {
  private readonly config: RemoteHostConfig;
  private readonly secretsStore: SecretStore;
  private readonly log: RemoteHostLogger;
  private readonly now: () => number;
  private readonly api: RemoteServerApi;
  private readonly credentials: CredentialManager;
  private readonly workspaces: WorkspaceAuthority;

  private identity: StoredIdentity | undefined;
  private acpHost: CraneAcpHost | undefined;
  private acpAgent: AcpAgent | undefined;
  private acpStarting: Promise<void> | undefined;
  private channel: ControlChannel | undefined;
  private readonly tunnels = new Map<string, ActiveTunnel>();
  /** One Relay budget per Host: every tunnel shares the same control socket. */
  private relayWindow: { startedAt: number; frames: number; bytes: number; tail: Promise<void> } | undefined;
  private readonly handshakeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private status: RemoteHostStatus;
  private running = false;
  private loop: Promise<void> | undefined;
  private readonly listeners = new Set<(status: RemoteHostStatus) => void>();
  private stopRequested = false;
  private revoked = false;
  private account: string | undefined;
  private stopGate: Promise<void> = Promise.resolve();
  private resolveStopGate: (() => void) | undefined;

  /**
   * Serialise Relay frames so a long turn cannot trip the Relay's per-second
   * message budget (which surfaces as `4001 RATE_LIMITED` and a reconnect loop).
   * Every tunnel shares the control socket, so the window is per Host.
   */
  private paceRelayFrame(bytes: number): Promise<void> {
    let window = this.relayWindow;
    if (window === undefined) {
      window = { startedAt: this.now(), frames: 0, bytes: 0, tail: Promise.resolve() };
      this.relayWindow = window;
    }
    const current = window;
    current.tail = current.tail.then(async () => {
      const started = this.now();
      if (started - current.startedAt >= 1000) {
        current.startedAt = started;
        current.frames = 0;
        current.bytes = 0;
      }
      if (current.frames >= RELAY_FRAME_BUDGET || current.bytes + bytes > RELAY_BYTE_BUDGET) {
        const wait = 1000 - (this.now() - current.startedAt);
        if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
        current.startedAt = this.now();
        current.frames = 0;
        current.bytes = 0;
      }
      current.frames += 1;
      current.bytes += bytes;
    });
    return current.tail;
  }

  private constructor(
    private readonly options: RemoteHostServiceOptions,
    config: RemoteHostConfig,
    api: RemoteServerApi,
    credentials: CredentialManager,
    workspaces: WorkspaceAuthority
  ) {
    this.config = config;
    this.secretsStore = options.secrets;
    this.log = options.log;
    this.now = options.now ?? Date.now;
    this.api = api;
    this.credentials = credentials;
    this.workspaces = workspaces;
    this.status = {
      enabled: config.enabled,
      state: config.enabled ? 'starting' : 'disabled',
      backend: 'crane',
      peers: [],
      updatedAt: this.now(),
    };
  }

  static async create(options: RemoteHostServiceOptions): Promise<RemoteHostService> {
    const config = validateConfig(options.config);
    const api = new RemoteServerApi(
      normalizeBaseUrl(config.baseUrl, config.allowInsecureHttp === true)
    );
    const credentials = await CredentialManager.create(
      options.secrets,
      api,
      options.log,
      options.version
    );
    const workspaces = new WorkspaceAuthority(config.workspaceRoots, options.onWorkspaceRootAdded);
    return new RemoteHostService(options, config, api, credentials, workspaces);
  }

  getStatus(): RemoteHostStatus {
    return { ...this.status, peers: [...this.status.peers] };
  }

  /**
   * Read-only account/model/quota view for the desktop UI. The account Bearer
   * is stored in the OS-encrypted secret blob and never exposed to the renderer.
   */
  async accountOverview(): Promise<{
    signedIn: boolean;
    email?: string;
    models?: unknown;
    usage?: unknown;
    error?: string;
  }> {
    const email = this.credentials.current?.account;
    const token = this.credentials.accountToken;
    if (token === undefined) {
      return { signedIn: false, ...(email ? { email } : {}) };
    }
    try {
      const [models, usage] = await Promise.all([
        this.api.accountModels(token),
        this.api.accountUsage(token, 5),
      ]);
      return { signedIn: true, ...(email ? { email } : {}), models, usage };
    } catch (error) {
      return {
        signedIn: true,
        ...(email ? { email } : {}),
        error: error instanceof ServerApiError ? error.code : 'ACCOUNT_INFO_UNAVAILABLE',
      };
    }
  }

  subscribe(listener: (status: RemoteHostStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async start(): Promise<void> {
    if (!this.config.enabled) {
      this.setState('disabled');
      return;
    }
    if (this.running) return;
    this.running = true;
    this.stopRequested = false;
    this.revoked = false;
    this.stopGate = new Promise<void>((resolve) => {
      this.resolveStopGate = resolve;
    });

    const stored = await this.secretsStore.load();
    this.identity = createIdentity(stored.identity);
    if (stored.identity === undefined) {
      // Keep the credential manager's snapshot authoritative; saving through a
      // second in-memory copy would clobber credentials written by a rotation.
      await this.credentials.updateSecrets((secrets) => ({ ...secrets, identity: this.identity }));
      this.log.info('remote host identity created');
    }
    this.setState('connecting');
    this.loop = this.runLoop();
  }

  async stop(): Promise<void> {
    this.stopRequested = true;
    this.resolveStopGate?.();
    this.running = false;
    this.closeAllTunnels('host stopped');
    this.channel?.close(1000, 'host stopped');
    this.channel = undefined;
    this.acpHost?.close();
    this.acpHost = undefined;
    this.acpAgent?.close();
    this.acpAgent = undefined;
    this.acpStarting = undefined;
    await this.loop?.catch(() => undefined);
    this.loop = undefined;
    this.setState('disabled');
  }

  async revoke(): Promise<void> {
    this.revoked = true;
    this.stopRequested = true;
    this.resolveStopGate?.();
    this.closeAllTunnels('device revoked');
    this.channel?.close(1000, 'device revoked');
    this.channel = undefined;
    await this.credentials.revoke();
    // A revoked device id must not be reused: the coordinator permanently
    // rejects it. Drop the identity so the next sign-in registers a fresh key.
    await this.credentials.updateSecrets((secrets) => ({ ...secrets, identity: undefined }));
    this.identity = undefined;
    this.setState('revoked');
  }

  /** Clears device credentials but keeps the identity, used before re-login. */
  async clearCredentials(): Promise<void> {
    await this.credentials.clear('Re-authentication requested from the desktop UI.');
  }

  /** Local sign-out: removes device + account tokens, keeps the identity key. */
  async logoutLocal(): Promise<void> {
    await this.credentials.clearAccountSession();
    await this.credentials.clear('Signed out from the desktop account menu.');
  }

  private async runLoop(): Promise<void> {
    let attempt = 0;
    let replacedAttempts = 0;
    try {
      while (!this.stopRequested) {
        // A server-initiated close (4009) can follow a long healthy session;
        // reconnect immediately instead of leaving the phone offline for the
        // full random backoff. Failed handshakes keep the exponential delay.
        let wasOnline = false;
        try {
          const identity = this.requireIdentity();
          const credentials = await this.credentials.ensure(this.config, identity);
          this.account = credentials.account;
          this.setState('connecting');
          const channel = await this.openControl(credentials);
          this.channel = channel;
          wasOnline = true;
          attempt = 0;
          this.setState('online');
          const close = await channel.closed;
          this.channel = undefined;
          this.closeAllTunnels('control channel closed');
          if (this.stopRequested) break;
          this.log.warn('remote control channel closed', {
            status: close.code,
            reason: sanitizeReason(close.reason),
          });
          if (classifyControlClose(close.code, close.reason).replaced) {
            // 4003 means another process registered the same deviceId. This is
            // recoverable (dev + installed app share userData), so retry; only
            // give up after three consecutive replacements.
            replacedAttempts += 1;
            if (replacedAttempts >= 3) {
              this.log.warn('remote host connection replaced repeatedly', {
                attempts: replacedAttempts,
              });
              this.setState('error', { code: 'CONNECTION_REPLACED' });
              break;
            }
            this.setState('reconnecting', { code: 'CONNECTION_REPLACED' });
          } else {
            replacedAttempts = 0;
            if (this.terminalClose(close.code, close.reason)) break;
            if (needsRefresh(close.code, close.reason)) {
              try {
                await this.credentials.refresh(this.config, credentials.accessToken);
              } catch (error) {
                if (error instanceof RemoteAuthRequiredError) {
                  this.setState('auth-required', { code: 'AUTH_REQUIRED' });
                  break;
                }
                this.log.warn('remote host token refresh failed', {
                  code: error instanceof ServerApiError ? error.code : 'REFRESH_FAILED',
                });
                this.setState('reconnecting', { code: 'REFRESH_FAILED' });
              }
            } else {
              this.setState('reconnecting');
            }
          }
        } catch (error) {
          if (this.stopRequested) break;
          if (error instanceof RemoteAuthRequiredError) {
            this.setState('auth-required', { code: 'AUTH_REQUIRED' });
            this.log.warn('remote host requires re-authorization');
            break;
          }
          if (error instanceof ControlHandshakeError) {
            if (error.code === 'DEVICE_REVOKED') {
              this.revoked = true;
              await this.credentials.clear('The remote device was revoked.');
              this.setState('revoked');
              break;
            }
            if (error.code === 'AUTH_INVALID' || error.code === 'TOKEN_EXPIRED') {
              try {
                await this.credentials.refresh(this.config);
              } catch (refreshError) {
                if (refreshError instanceof RemoteAuthRequiredError) {
                  this.setState('auth-required', { code: 'AUTH_REQUIRED' });
                  break;
                }
                this.log.warn('remote host token refresh failed', {
                  code:
                    refreshError instanceof ServerApiError
                      ? refreshError.code
                      : 'REFRESH_FAILED',
                });
                this.setState('reconnecting', { code: 'REFRESH_FAILED' });
              }
            } else if (error.code === 'UNSUPPORTED_VERSION') {
              this.setState('error', { code: 'UNSUPPORTED_VERSION' });
              break;
            }
          }
          if (
            error instanceof ServerApiError &&
            (error.code === 'DEVICE_REVOKED' ||
              error.code === 'AUTH_INVALID' ||
              error.code === 'ACCOUNT_AUTH_REQUIRED' ||
              error.code === 'DEVICE_OWNERSHIP_REQUIRED')
          ) {
            if (error.code === 'DEVICE_REVOKED') {
              this.revoked = true;
              await this.credentials.clear('The remote device was revoked.');
              this.setState('revoked');
            } else {
              this.setState('auth-required', { code: error.code });
            }
            break;
          }
          const code =
            error instanceof ControlHandshakeError
              ? error.code
              : error instanceof ServerApiError
                ? error.code
                : 'CONNECTION_FAILED';
          this.setState('reconnecting', { code });
          this.log.warn('remote host connection attempt failed', { code });
        }
        attempt += 1;
        if (this.stopRequested) break;
        const backoffMs = wasOnline
          ? 500 + Math.random() * 1_000
          : Math.min(this.options.reconnectMaxDelayMs ?? RECONNECT_MAX_DELAY_MS, 1_000 * 2 ** Math.min(attempt, 4));
        await Promise.race([delay(backoffMs), this.stopGate]);
        this.log.info('remote host reconnecting', { attempt });
      }
    } finally {
      // A single unexpected exception must never leave `running` stuck at true,
      // which would make every later `start()` a silent no-op.
      this.running = false;
    }
  }

  private async openControl(credentials: StoredCredentials): Promise<ControlChannel> {
    const identity = this.requireIdentity();
    const url = new URL(this.config.baseUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/ws/v1/connect`;
    const options: ControlChannelOptions = {
      url: url.toString(),
      deviceId: identity.deviceId,
      accessToken: credentials.accessToken,
      clientVersion: this.options.version,
      capabilities: CRANE_HOST_CAPABILITIES,
      log: this.log,
      ...(this.options.controlWebSocket ? { webSocket: this.options.controlWebSocket } : {}),
      helloTimeoutMs: HELLO_TIMEOUT_MS,
      onFrame: (frame) => this.handleControlFrame(frame),
      onClose: () => undefined,
    };
    const channel = new ControlChannel(options);
    await channel.connect();
    return channel;
  }

  private terminalClose(code: number, reason: string): boolean {
    if (code === 4004 || reason === 'device revoked' || reason === 'DEVICE_REVOKED') {
      this.revoked = true;
      void this.credentials.clear('The remote device was revoked.');
      this.closeAllTunnels('device revoked');
      this.setState('revoked');
      return true;
    }
    if (code === 4003) {
      this.setState('error', { code: 'CONNECTION_REPLACED' });
      return true;
    }
    if (code === 4011) {
      this.setState('error', { code: 'UNSUPPORTED_VERSION' });
      return true;
    }
    return false;
  }

  // --------------------------------------------------------------- control

  private async handleControlFrame(frame: ControlFrame): Promise<void> {
    switch (frame.type) {
      case 'connect.incoming':
        await this.handleConnectIncoming(frame.payload);
        return;
      case 'connect.rejected':
        this.log.warn('remote connect rejected by the coordinator');
        return;
      case 'secure.handshake':
        await this.handleHandshake(frame.payload);
        return;
      case 'relay':
        await this.handleRelay(frame.payload);
        return;
      case 'connect.accepted':
        return;
      case 'transport.selected':
      case 'signal.offer':
      case 'signal.answer':
      case 'signal.ice':
        // P0 implements Relay only; P2P/TURN signaling is not negotiated.
        return;
      case 'error': {
        const payload = frame.payload as Record<string, unknown>;
        if (typeof payload.connectionId === 'string') {
          this.dropTunnel(payload.connectionId, 'server closed connection');
          return;
        }
        if (payload.code === 'DEVICE_REVOKED') {
          this.revoked = true;
          void this.credentials.clear('The remote device was revoked.');
          this.closeAllTunnels('device revoked');
          this.setState('revoked');
          return;
        }
        return;
      }
      default:
        return;
    }
  }

  private async handleConnectIncoming(raw: unknown): Promise<void> {
    const payload = raw as Record<string, unknown>;
    const connectionId = boundedString(payload.connectionId);
    const clientDeviceId = boundedString(payload.clientDeviceId);
    const clientIdentityKey = boundedString(payload.clientIdentityKey);
    if (connectionId === undefined || clientDeviceId === undefined || clientIdentityKey === undefined) {
      this.log.warn('remote connect.incoming payload is invalid');
      return;
    }
    if (payload.authorization !== 'account') {
      this.rejectConnect(connectionId, 'authorization');
      return;
    }
    if (this.tunnels.size >= HOST_LIMITS.maxPeers) {
      this.rejectConnect(connectionId, 'capacity');
      return;
    }

    let device;
    try {
      device = await this.deviceForPeer(clientDeviceId);
    } catch (error) {
      // Membership-protected lookup failed: cross-account, revoked, or unknown.
      this.log.warn('remote connect rejected by account authorization', {
        code: error instanceof ServerApiError ? error.code : 'UNKNOWN',
      });
      this.rejectConnect(
        connectionId,
        error instanceof RemoteAuthRequiredError ? 'auth' : 'membership'
      );
      return;
    }
    if (
      device.role !== 'client' ||
      device.deviceId !== clientDeviceId ||
      device.identityKey !== clientIdentityKey
    ) {
      this.rejectConnect(connectionId, 'identity');
      return;
    }

    const pinned = await this.pinnedPeer(clientDeviceId);
    if (pinned !== undefined && pinned.identityKey !== device.identityKey) {
      // A changed key for the same membership is never auto-rotated in P0.
      this.rejectConnect(connectionId, 'pinned-key');
      return;
    }
    if (pinned === undefined) {
      await this.pinPeer({
        deviceId: device.deviceId,
        identityKey: device.identityKey,
        membershipId: device.membershipId ?? device.deviceId,
        name: device.name,
        platform: device.platform,
        pinnedAt: this.now(),
      });
    }

    try {
      await this.ensureAcp();
    } catch {
      this.log.warn('remote connect rejected because the ACP bridge is unavailable');
      this.rejectConnect(connectionId, 'acp');
      return;
    }

    const identity = this.requireIdentity();
    this.dropTunnel(connectionId, 'replaced');
    const tunnel = new SecureTunnel({
      connectionId,
      hostDeviceId: identity.deviceId,
      peerDeviceId: clientDeviceId,
      hostPrivateKey: identity.privateKey,
      hostPublicKey: identity.publicKey,
      peerPublicKey: device.identityKey,
      log: this.log,
      transport: {
        sendCiphertext: async (counter, ciphertext) => {
          await this.paceRelayFrame(ciphertext.byteLength);
          this.channel?.sendControl('relay', {
            connectionId,
            targetDeviceId: clientDeviceId,
            counter,
            ciphertext: toBase64Url(ciphertext),
          });
        },
        onClosed: (reason) => this.dropTunnel(connectionId, reason),
      },
      onMessage: async (message) => {
        const active = this.tunnels.get(connectionId);
        if (active === undefined) return;
        await active.rpc.handle(message);
      },
    });
    const acpPeer = this.requireAcpHost().attachPeer(connectionId);
    const rpc = new RemoteRpcPeer({
      connectionId,
      tunnel,
      acp: acpPeer,
      log: this.log,
      isRevoked: () => this.revoked,
    });
    this.tunnels.set(connectionId, {
      tunnel,
      rpc,
      peerDeviceId: clientDeviceId,
    });
    // P0 reuses the control socket for relay frames; there is no independent
    // relay endpoint/ticket to advertise. Clients must rely on connectionId only.
    this.channel?.sendControl('connect.accepted', { connectionId });
    this.startHandshakeTimer(connectionId);
    this.log.info('remote connection accepted', {
      connection: correlationRef(connectionId),
      peer: correlationRef(clientDeviceId),
    });
    this.publishStatus();
  }

  private async handleHandshake(raw: unknown): Promise<void> {
    const payload = raw as Record<string, unknown>;
    const connectionId = boundedString(payload.connectionId);
    const targetDeviceId = boundedString(payload.targetDeviceId);
    const step = payload.step;
    const data = payload.data;
    if (connectionId === undefined || typeof step !== 'number' || typeof data !== 'string') return;
    const active = this.tunnels.get(connectionId);
    if (active === undefined || step !== 1) return;
    const identity = this.requireIdentity();
    if (targetDeviceId !== identity.deviceId) {
      this.dropTunnel(connectionId, 'handshake target mismatch');
      return;
    }
    let reply: Uint8Array;
    try {
      reply = active.tunnel.acceptHandshake(fromBase64Url(data));
    } catch {
      // Wrong identity key or malformed Noise message: fail closed.
      this.log.warn('remote Noise handshake failed', {
        connection: correlationRef(connectionId),
      });
      this.dropTunnel(connectionId, 'handshake failed');
      return;
    }
    this.clearHandshakeTimer(connectionId);
    this.channel?.sendControl('secure.handshake', {
      connectionId,
      targetDeviceId: active.peerDeviceId,
      step: 2,
      data: toBase64Url(reply),
    });
    this.log.info('remote secure channel ready', {
      connection: correlationRef(connectionId),
      transport: 'Relay',
    });
  }

  private async handleRelay(raw: unknown): Promise<void> {
    const payload = raw as Record<string, unknown>;
    const connectionId = boundedString(payload.connectionId);
    const targetDeviceId = boundedString(payload.targetDeviceId);
    const ciphertext = payload.ciphertext;
    if (connectionId === undefined || typeof ciphertext !== 'string') return;
    const active = this.tunnels.get(connectionId);
    if (active === undefined) return;
    if (targetDeviceId !== this.requireIdentity().deviceId) return;
    try {
      await active.tunnel.receive(fromBase64Url(ciphertext));
    } catch {
      this.log.warn('remote secure frame rejected', {
        connection: correlationRef(connectionId),
      });
      this.dropTunnel(connectionId, 'secure frame rejected');
    }
  }

  /**
   * Peer lookup with one reactive token refresh. The control channel staying
   * open does not guarantee its REST token is fresh; a 401 here used to turn
   * into a permanent-looking `membership` rejection.
   */
  private async deviceForPeer(deviceId: string) {
    try {
      return await this.api.deviceFor(deviceId);
    } catch (error) {
      if (!(error instanceof ServerApiError) || error.status !== 401) throw error;
      const current = this.credentials.current;
      await this.credentials.refresh(this.config, current?.accessToken);
      return this.api.deviceFor(deviceId);
    }
  }

  private rejectConnect(connectionId: string, reason: string): void {
    try {
      this.channel?.sendControl('connect.rejected', {
        connectionId,
        code: reason,
        message: reason,
      });
    } catch {
      // The control channel is already gone.
    }
    this.log.warn('remote connect rejected by the host', {
      connection: correlationRef(connectionId),
      reason: reason.split(' ')[0],
      code: reason,
    });
  }

  private startHandshakeTimer(connectionId: string): void {
    this.clearHandshakeTimer(connectionId);
    this.handshakeTimers.set(
      connectionId,
      setTimeout(() => {
        this.handshakeTimers.delete(connectionId);
        this.dropTunnel(connectionId, 'handshake timeout');
      }, HANDSHAKE_TIMEOUT_MS)
    );
  }

  private clearHandshakeTimer(connectionId: string): void {
    const timer = this.handshakeTimers.get(connectionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.handshakeTimers.delete(connectionId);
    }
  }

  private dropTunnel(connectionId: string, reason: string): void {
    this.clearHandshakeTimer(connectionId);
    const active = this.tunnels.get(connectionId);
    if (active === undefined) return;
    this.tunnels.delete(connectionId);
    active.rpc.detach();
    active.tunnel.close(reason);
    this.log.info('remote connection dropped', {
      connection: correlationRef(connectionId),
      reason: reason.split(' ')[0],
    });
    this.publishStatus();
  }

  private closeAllTunnels(reason: string): void {
    for (const connectionId of [...this.tunnels.keys()]) {
      this.dropTunnel(connectionId, reason);
    }
  }

  // ------------------------------------------------------------------- ACP

  private requireAcpHost(): CraneAcpHost {
    if (this.acpHost !== undefined) return this.acpHost;
    throw new Error('The ACP bridge is not connected yet.');
  }

  private ensureAcp(): Promise<void> {
    if (this.acpHost !== undefined) return Promise.resolve();
    if (this.acpStarting !== undefined) return this.acpStarting;
    this.acpStarting = this.connectAcp().finally(() => {
      this.acpStarting = undefined;
    });
    return this.acpStarting;
  }

  private async connectAcp(): Promise<void> {
    const resolveUrl = async (): Promise<string | undefined> => {
      const url = await this.options.resolveAcpUrl();
      return url ?? undefined;
    };
    const agent = this.options.createAcpAgent
      ? await this.options.createAcpAgent(resolveUrl)
      : await this.connectLoopbackAcp(resolveUrl);
    this.acpAgent = agent;
    this.acpHost = new CraneAcpHost({
      agent,
      workspaces: this.workspaces,
      log: this.log,
      ...(this.options.now ? { now: this.options.now } : {}),
    });
    void agent.closed.then(() => {
      this.log.warn('loopback ACP closed; remote sessions cannot continue');
      this.acpHost?.close();
      this.acpHost = undefined;
      this.acpAgent = undefined;
    });
  }

  private async connectLoopbackAcp(
    resolveUrl: () => Promise<string | undefined>
  ): Promise<AcpAgent> {
    const url = await resolveUrl();
    if (!url) throw new Error('The loopback ACP URL is not available.');
    return LoopbackAcpAgent.connect(
      {
        wsUrl: url,
        log: this.log,
        clientVersion: this.options.version,
        ...(this.options.acpWebSocket ? { webSocket: this.options.acpWebSocket } : {}),
      },
      {
        sessionUpdate: async (notification) => {
          await this.acpHost?.handleSessionUpdate(notification);
        },
        requestPermission: async (request) => {
          if (this.acpHost === undefined) return { outcome: { outcome: 'cancelled' } };
          return this.acpHost.requestPermission(request);
        },
      }
    );
  }

  // -------------------------------------------------------------- status

  private setState(state: RemoteHostState, extra?: { code?: string }): void {
    const identity = this.identity;
    this.status = {
      enabled: this.config.enabled,
      state,
      backend: 'crane',
      peers: [...this.tunnels.values()].map((active) => ({
        peer: correlationRef(active.peerDeviceId) ?? 'unknown',
        transport: 'Relay' as const,
      })),
      ...(identity === undefined
        ? {}
        : {
            device: {
              deviceId: identity.deviceId,
              name: this.config.deviceName,
              ...(this.account ? { account: this.account } : {}),
            },
          }),
      ...(extra?.code === undefined ? {} : { lastErrorCode: extra.code }),
      updatedAt: this.now(),
    };
    this.publishStatus();
  }

  private publishStatus(): void {
    this.status = {
      ...this.status,
      peers: [...this.tunnels.values()].map((active) => ({
        peer: correlationRef(active.peerDeviceId) ?? 'unknown',
        transport: 'Relay' as const,
      })),
      updatedAt: this.now(),
    };
    const snapshot = this.getStatus();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // A broken status listener must not break the host.
      }
    }
  }

  private requireIdentity(): StoredIdentity {
    if (this.identity === undefined) throw new Error('The Remote Host identity is not loaded.');
    return this.identity;
  }

  private async pinnedPeer(deviceId: string): Promise<PinnedPeer | undefined> {
    const secrets = await this.secretsStore.load();
    return secrets.pinnedPeers.find((peer) => peer.deviceId === deviceId);
  }

  private async pinPeer(peer: PinnedPeer): Promise<void> {
    await this.credentials.updateSecrets((secrets) => ({
      ...secrets,
      pinnedPeers: [
        ...secrets.pinnedPeers.filter((item) => item.deviceId !== peer.deviceId),
        peer,
      ],
    }));
  }
}

function needsRefresh(code: number, reason: string): boolean {
  return code === 4002 || reason === 'AUTH_INVALID' || reason === 'TOKEN_EXPIRED';
}

function boundedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : undefined;
}

function sanitizeReason(reason: string): string {
  return /^[A-Za-z0-9 _.-]{0,64}$/.test(reason) ? reason : 'unknown';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
