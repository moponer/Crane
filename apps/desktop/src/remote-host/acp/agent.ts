import {
  client,
  methods,
  type ClientConnection,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import { createWebSocketStream, type WebSocketConstructor } from '@agentclientprotocol/sdk/experimental/ws-client';
import { WebSocket as NodeWebSocket } from 'ws';

import type { RemoteHostLogger } from '../logger';

export type AcpPromptBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string };

export interface AcpSessionInfo {
  sessionId: string;
  cwd?: string;
  title?: string;
  updatedAt?: string;
  /** True when the engine has an active run for this session. */
  running?: boolean;
}

export interface AcpPermissionBridge {
  /** Called for every upstream `session/request_permission`. */
  requestPermission(request: RequestPermissionRequest): Promise<RequestPermissionResponse>;
  /** Called for every upstream `session/update`. */
  sessionUpdate(notification: SessionNotification): Promise<void>;
}

/**
 * Narrow ACP agent boundary. The Remote Host talks only to this interface, so
 * the wire adapter can be replaced with a fake in unit tests without weakening
 * the production path.
 */
export interface AcpAgent {
  readonly initializeResult: Record<string, unknown>;
  listSessions(cwd: string, cursor?: string): Promise<{ sessions: AcpSessionInfo[]; nextCursor?: string }>;
  newSession(cwd: string): Promise<Record<string, unknown> & { sessionId: string }>;
  loadSession(
    sessionId: string,
    cwd: string
  ): Promise<Record<string, unknown>>;
  prompt(
    sessionId: string,
    blocks: readonly AcpPromptBlock[]
  ): Promise<{ stopReason: string; usage?: Record<string, number> }>;
  cancel(sessionId: string): Promise<void>;
  setMode(sessionId: string, modeId: string): Promise<unknown>;
  setConfigOption(sessionId: string, configId: string, value: string): Promise<unknown>;
  close(): void;
  readonly closed: Promise<void>;
}

export interface LoopbackAcpAgentOptions {
  wsUrl: string;
  log: RemoteHostLogger;
  clientVersion: string;
  /** Injected in tests; defaults to the platform WebSocket. */
  webSocket?: WebSocketConstructor;
  initializeTimeoutMs?: number;
  callTimeoutMs?: number;
}

const DEFAULT_INITIALIZE_TIMEOUT_MS = 15_000;
const DEFAULT_CALL_TIMEOUT_MS = 300_000;

/**
 * ACP client over the crane-engine loopback WebSocket (`/acp?token=...`).
 * The socket never leaves 127.0.0.1; Remote Clients only see this adapter.
 */
export class LoopbackAcpAgent implements AcpAgent {
  initializeResult: Record<string, unknown> = {};
  private connection: ClientConnection | undefined;
  private readonly closedPromise: Promise<void>;
  private resolveClosed: () => void = () => undefined;
  private readonly log: RemoteHostLogger;

  private constructor(
    private readonly options: LoopbackAcpAgentOptions,
    private readonly bridge: AcpPermissionBridge
  ) {
    this.log = options.log;
    this.closedPromise = new Promise<void>((resolve) => {
      this.resolveClosed = resolve;
    });
  }

  static async connect(
    options: LoopbackAcpAgentOptions,
    bridge: AcpPermissionBridge
  ): Promise<LoopbackAcpAgent> {
    const agent = new LoopbackAcpAgent(options, bridge);
    await agent.open();
    return agent;
  }

  get closed(): Promise<void> {
    return this.closedPromise;
  }

  async listSessions(
    cwd: string,
    cursor?: string
  ): Promise<{ sessions: AcpSessionInfo[]; nextCursor?: string }> {
    const result = await this.request<Record<string, unknown>>('session/list', {
      cwd,
      ...(cursor === undefined ? {} : { cursor }),
    });
    const raw = Array.isArray(result.sessions) ? result.sessions : [];
    const sessions: AcpSessionInfo[] = [];
    for (const item of raw) {
      if (typeof item !== 'object' || item === null) continue;
      const record = item as Record<string, unknown>;
      if (typeof record.sessionId !== 'string') continue;
      const meta = typeof record._meta === 'object' && record._meta !== null
        ? record._meta as Record<string, unknown>
        : undefined;
      sessions.push({
        sessionId: record.sessionId,
        ...(typeof record.cwd === 'string' ? { cwd: record.cwd } : {}),
        ...(typeof record.title === 'string' ? { title: record.title } : {}),
        ...(typeof record.updatedAt === 'string' ? { updatedAt: record.updatedAt } : {}),
        ...(meta?.craneActive === true ? { running: true } : {}),
      });
    }
    return {
      sessions,
      ...(typeof result.nextCursor === 'string' && result.nextCursor.length > 0
        ? { nextCursor: result.nextCursor }
        : {}),
    };
  }

  async newSession(cwd: string): Promise<Record<string, unknown> & { sessionId: string }> {
    const result = await this.request<Record<string, unknown>>('session/new', {
      cwd,
      mcpServers: [],
    });
    if (typeof result.sessionId !== 'string' || result.sessionId.length === 0) {
      throw new Error('crane-engine returned session/new without a session id.');
    }
    return { ...result, sessionId: result.sessionId };
  }

  async loadSession(sessionId: string, cwd: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      'session/load',
      { sessionId, cwd, mcpServers: [] },
      DEFAULT_CALL_TIMEOUT_MS * 4
    );
  }

  async prompt(
    sessionId: string,
    blocks: readonly AcpPromptBlock[]
  ): Promise<{ stopReason: string; usage?: Record<string, number> }> {
    const result = await this.request<Record<string, unknown>>(
      'session/prompt',
      { sessionId, prompt: blocks },
      DEFAULT_CALL_TIMEOUT_MS
    );
    const stopReason = typeof result.stopReason === 'string' ? result.stopReason : 'end_turn';
    return {
      stopReason,
      ...(isUsage(result.usage) ? { usage: result.usage } : {}),
    };
  }

  async cancel(sessionId: string): Promise<void> {
    this.requireConnection().agent
      .notify(methods.agent.session.cancel, { sessionId })
      .catch(() => undefined);
  }

  async setMode(sessionId: string, modeId: string): Promise<unknown> {
    return this.request('session/set_mode', { sessionId, modeId });
  }

  async setConfigOption(sessionId: string, configId: string, value: string): Promise<unknown> {
    return this.request('session/set_config_option', { sessionId, configId, value });
  }

  close(): void {
    this.connection?.close();
    this.resolveClosed();
  }

  private async open(): Promise<void> {
    const webSocket =
      this.options.webSocket ??
      loopbackWebSocket(this.options.wsUrl) ??
      (globalThis.WebSocket as unknown as WebSocketConstructor | undefined);
    if (typeof webSocket !== 'function') {
      throw new Error('No WebSocket implementation is available for the loopback ACP client.');
    }
    const app = client({ name: 'crane-remote-host' })
      .onNotification(methods.client.session.update, async (context) => {
        await this.bridge.sessionUpdate(context.params);
      })
      .onRequest(methods.client.session.requestPermission, (context) =>
        this.bridge.requestPermission(context.params)
      );

    const stream = createWebSocketStream(this.options.wsUrl, {
      protocols: [],
      WebSocket: webSocket,
    });
    const connection = app.connect(stream);
    this.connection = connection;
    connection.closed.then(
      () => this.handleClosed(),
      () => this.handleClosed()
    );

    this.initializeResult = await withTimeout(
      connection.agent.request<Record<string, unknown>, Record<string, unknown>>('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'crane-remote-host', version: this.options.clientVersion },
      }),
      this.options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS,
      'ACP initialize timed out.'
    );
    this.log.info('loopback ACP initialized', {
      version:
        typeof this.initializeResult.protocolVersion === 'number'
          ? String(this.initializeResult.protocolVersion)
          : 'unknown',
    });
  }

  private request<T>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = this.options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS
  ): Promise<T> {
    const connection = this.requireConnection();
    return withTimeout(
      connection.agent.request<T>(method, params, undefined),
      timeoutMs,
      `ACP ${method} timed out.`
    );
  }

  private requireConnection(): ClientConnection {
    if (this.connection === undefined) {
      throw new Error('The loopback ACP connection is not open.');
    }
    return this.connection;
  }

  private handleClosed(): void {
    this.resolveClosed();
    this.log.warn('loopback ACP connection closed');
  }
}

/**
 * The local crane-engine serves ACP over TLS with a self-signed loopback
 * certificate. Node's global WebSocket verifies it and closes immediately, so
 * use ws with verification disabled only for loopback ACP URLs.
 */
function loopbackWebSocket(url: string): WebSocketConstructor | undefined {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return undefined;
  }
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return undefined;
  class LoopbackWebSocket extends NodeWebSocket {
    constructor(
      address: string,
      protocols?: string | string[],
      options?: { headers?: Record<string, string> }
    ) {
      super(address, protocols, { ...options, rejectUnauthorized: false });
    }
  }
  return LoopbackWebSocket as unknown as WebSocketConstructor;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function isUsage(value: unknown): value is Record<string, number> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
