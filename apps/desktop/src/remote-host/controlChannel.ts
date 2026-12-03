import {
  createControlFrame,
  decodeControlFrame,
  encodeControlFrame,
  type ControlFrame,
} from './vendor/dsh-protocol/index';

import type { RemoteHostLogger } from './logger';

export interface ControlWebSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type ControlWebSocketConstructor = new (url: string) => ControlWebSocket;

export interface ControlHelloAck {
  protocol: 1;
  serverVersion: string;
  connectionSessionId: string;
  heartbeatIntervalMs: number;
  maxControlFrameBytes: number;
  maxRelayFrameBytes: number;
  capabilities?: string[];
  webrtcEnabled?: boolean;
  webrtcFallbackTimeoutMs?: number;
}

/** A hello rejection that carries the coordinator's error code. */
export class ControlHandshakeError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'ControlHandshakeError';
  }
}

export interface ControlChannelOptions {
  url: string;
  deviceId: string;
  accessToken: string;
  clientVersion: string;
  capabilities: readonly string[];
  log: RemoteHostLogger;
  webSocket?: ControlWebSocketConstructor;
  onFrame: (frame: ControlFrame) => Promise<void> | void;
  onClose: (info: { code: number; reason: string; error?: string }) => void;
  helloTimeoutMs?: number;
}

const OPEN = 1;

/**
 * Authenticated WebSocket control channel.
 *
 * Enforces the protocol's hello-first rule, negotiated frame limits, ping/pong
 * and heartbeat expiry. Business payloads never travel here.
 */
export class ControlChannel {
  private socket: ControlWebSocket | undefined;
  private ack: ControlHelloAck | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private lastSeenAt = 0;
  private isClosed = false;
  private helloResolve: ((ack: ControlHelloAck) => void) | undefined;
  private helloReject: ((error: Error) => void) | undefined;
  private helloTimeout: ReturnType<typeof setTimeout> | undefined;
  private readonly closedPromise: Promise<{ code: number; reason: string }>;
  private resolveClosed: (info: { code: number; reason: string }) => void = () => undefined;

  constructor(private readonly options: ControlChannelOptions) {
    this.closedPromise = new Promise((resolve) => {
      this.resolveClosed = resolve;
    });
  }

  get closed(): Promise<{ code: number; reason: string }> {
    return this.closedPromise;
  }

  get negotiated(): ControlHelloAck | undefined {
    return this.ack;
  }

  async connect(): Promise<ControlHelloAck> {
    const Ctor =
      this.options.webSocket ??
      (globalThis.WebSocket as unknown as ControlWebSocketConstructor | undefined);
    if (typeof Ctor !== 'function') {
      throw new Error('No WebSocket implementation is available for the Remote control channel.');
    }
    const socket = new Ctor(this.options.url);
    this.socket = socket;
    const opened = new Promise<ControlHelloAck>((resolve, reject) => {
      this.helloResolve = resolve;
      this.helloReject = reject;
      this.helloTimeout = setTimeout(() => {
        this.failHello(new Error('The Remote control channel did not acknowledge hello in time.'));
        this.closeSocket(1000, 'hello timeout');
      }, this.options.helloTimeoutMs ?? 10_000);
    });

    socket.onopen = () => {
      this.lastSeenAt = Date.now();
      this.send(
        createControlFrame('hello', {
          role: 'host',
          deviceId: this.options.deviceId,
          accessToken: this.options.accessToken,
          protocols: [1],
          capabilities: [...new Set(this.options.capabilities)],
          clientVersion: this.options.clientVersion,
        })
      );
    };
    socket.onmessage = (event) => {
      void this.handleData(event.data);
    };
    socket.onclose = (event) => {
      this.handleClose(event.code, event.reason ?? '');
    };
    socket.onerror = () => {
      this.failHello(new Error('The Remote control channel failed to connect.'));
    };

    return opened;
  }

  send(frame: ControlFrame): void {
    const socket = this.socket;
    if (socket === undefined || this.isClosed || socket.readyState !== OPEN) {
      throw new Error('The Remote control channel is not open.');
    }
    socket.send(
      encodeControlFrame(frame, {
        ...(this.ack ? { maxControlFrameBytes: this.ack.maxControlFrameBytes } : {}),
        ...(this.ack ? { maxRelayFrameBytes: this.ack.maxRelayFrameBytes } : {}),
      })
    );
  }

  sendControl(type: ControlFrame['type'], payload: Record<string, unknown>): void {
    this.send(createControlFrame(type, payload));
  }

  close(code = 1000, reason = 'closed'): void {
    this.closeSocket(code, reason);
  }

  private async handleData(data: unknown): Promise<void> {
    if (this.isClosed) return;
    let frame: ControlFrame;
    try {
      const text = toText(data);
      if (text === undefined) {
        this.closeSocket(4008, 'binary control frame');
        return;
      }
      frame = decodeControlFrame(text, {
        ...(this.ack ? { maxControlFrameBytes: this.ack.maxControlFrameBytes } : {}),
        ...(this.ack ? { maxRelayFrameBytes: this.ack.maxRelayFrameBytes } : {}),
      });
    } catch {
      this.options.log.warn('invalid remote control frame');
      this.closeSocket(4008, 'invalid control frame');
      return;
    }

    this.lastSeenAt = Date.now();

    if (frame.type === 'hello.ack') {
      if (this.ack !== undefined) return;
      const ack = parseHelloAck(frame.payload);
      if (ack === undefined) {
        this.failHello(new Error('The Remote coordinator returned an invalid hello.ack.'));
        this.closeSocket(4008, 'invalid hello.ack');
        return;
      }
      this.ack = ack;
      this.startHeartbeat();
      const resolve = this.helloResolve;
      this.helloResolve = undefined;
      this.helloReject = undefined;
      if (this.helloTimeout !== undefined) {
        clearTimeout(this.helloTimeout);
        this.helloTimeout = undefined;
      }
      this.options.log.info('remote control channel authenticated', {
        version: ack.serverVersion,
      });
      resolve?.(ack);
      return;
    }

    if (this.ack === undefined) {
      // Only hello.ack (or an error frame) is legal before the ack.
      if (frame.type === 'error') {
        this.handleErrorFrame(frame);
        return;
      }
      this.closeSocket(4008, 'frame before hello.ack');
      return;
    }

    if (frame.type === 'ping') {
      const nonce = readNonce(frame.payload);
      if (nonce !== undefined) this.sendControl('pong', { nonce });
      return;
    }
    if (frame.type === 'pong') return;
    if (frame.type === 'error') {
      if (this.ack === undefined) {
        this.handleErrorFrame(frame);
        return;
      }
      const connectionScoped =
        typeof frame.payload === 'object' &&
        frame.payload !== null &&
        typeof (frame.payload as { connectionId?: unknown }).connectionId === 'string';
      try {
        await this.options.onFrame(frame);
      } catch {
        // The service owns connection-scoped failures.
      }
      if (!connectionScoped) this.handleErrorFrame(frame);
      return;
    }

    try {
      await this.options.onFrame(frame);
    } catch {
      this.closeSocket(4008, 'control frame rejected');
    }
  }

  private handleErrorFrame(frame: ControlFrame): void {
    const payload = frame.payload;
    const code =
      typeof payload === 'object' && payload !== null && typeof (payload as { code?: unknown }).code === 'string'
        ? (payload as { code: string }).code
        : 'CONNECTION_FAILED';
    if (this.ack === undefined) {
      this.failHello(new ControlHandshakeError(code, `The Remote coordinator rejected hello (${code}).`));
    }
    if (code === 'AUTH_INVALID' || code === 'TOKEN_EXPIRED' || code === 'DEVICE_REVOKED') {
      this.closeSocket(4002, code);
      return;
    }
    if (code === 'UNSUPPORTED_VERSION') {
      this.closeSocket(4011, 'unsupported version');
      return;
    }
    if (code === 'CONNECTION_REPLACED') {
      this.closeSocket(4003, 'connection replaced');
      return;
    }
    // A connection-scoped error is handled by the service (it names a
    // connectionId); do not tear down the control socket for it.
    const connectionScoped =
      typeof payload === 'object' &&
      payload !== null &&
      typeof (payload as { connectionId?: unknown }).connectionId === 'string';
    if (!connectionScoped) this.closeSocket(4001, code);
  }

  private startHeartbeat(): void {
    const ack = this.ack;
    if (ack === undefined) return;
    const interval = Math.max(1_000, Math.floor(ack.heartbeatIntervalMs));
    this.heartbeat = setInterval(() => {
      if (this.isClosed) return;
      if (Date.now() - this.lastSeenAt > interval * 3) {
        this.options.log.warn('remote control heartbeat timed out');
        this.closeSocket(4009, 'heartbeat timeout');
        return;
      }
      try {
        this.sendControl('ping', { nonce: randomNonce() });
      } catch {
        // The close handler owns the terminal state.
      }
    }, interval);
  }

  private closeSocket(code: number, reason: string): void {
    const socket = this.socket;
    this.isClosed = true;
    if (this.heartbeat !== undefined) {
      clearInterval(this.heartbeat);
      this.heartbeat = undefined;
    }
    if (this.helloTimeout !== undefined) {
      clearTimeout(this.helloTimeout);
      this.helloTimeout = undefined;
    }
    this.failHello(new Error(`The Remote control channel closed (${reason}).`));
    try {
      socket?.close(code, reason);
    } catch {
      // A socket that already closed is fine.
    }
    this.resolveClosed({ code, reason });
  }

  private handleClose(code: number, reason: string): void {
    if (this.isClosed) {
      this.options.onClose({ code, reason });
      return;
    }
    this.isClosed = true;
    if (this.heartbeat !== undefined) {
      clearInterval(this.heartbeat);
      this.heartbeat = undefined;
    }
    this.failHello(new Error(`The Remote control channel closed (${reason || code}).`));
    this.options.onClose({ code, reason });
    this.resolveClosed({ code, reason });
  }

  private failHello(error: Error): void {
    const reject = this.helloReject;
    this.helloReject = undefined;
    this.helloResolve = undefined;
    if (this.helloTimeout !== undefined) {
      clearTimeout(this.helloTimeout);
      this.helloTimeout = undefined;
    }
    reject?.(error);
  }
}

function parseHelloAck(payload: unknown): ControlHelloAck | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const ack = payload as Record<string, unknown>;
  if (
    ack.protocol !== 1 ||
    typeof ack.serverVersion !== 'string' ||
    typeof ack.connectionSessionId !== 'string' ||
    typeof ack.heartbeatIntervalMs !== 'number' ||
    !Number.isSafeInteger(ack.heartbeatIntervalMs) ||
    ack.heartbeatIntervalMs <= 0 ||
    typeof ack.maxControlFrameBytes !== 'number' ||
    typeof ack.maxRelayFrameBytes !== 'number'
  ) {
    return undefined;
  }
  return {
    protocol: 1,
    serverVersion: ack.serverVersion,
    connectionSessionId: ack.connectionSessionId,
    heartbeatIntervalMs: ack.heartbeatIntervalMs,
    maxControlFrameBytes: ack.maxControlFrameBytes,
    maxRelayFrameBytes: ack.maxRelayFrameBytes,
    ...(Array.isArray(ack.capabilities)
      ? { capabilities: ack.capabilities.filter((item): item is string => typeof item === 'string') }
      : {}),
    ...(typeof ack.webrtcEnabled === 'boolean' ? { webrtcEnabled: ack.webrtcEnabled } : {}),
    ...(typeof ack.webrtcFallbackTimeoutMs === 'number'
      ? { webrtcFallbackTimeoutMs: ack.webrtcFallbackTimeoutMs }
      : {}),
  };
}

function readNonce(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const nonce = (payload as { nonce?: unknown }).nonce;
  return typeof nonce === 'string' && nonce.length > 0 ? nonce : undefined;
}

function randomNonce(): string {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  return `n_${Date.now().toString(36)}`;
}

function toText(data: unknown): string | undefined {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    );
  }
  return undefined;
}
