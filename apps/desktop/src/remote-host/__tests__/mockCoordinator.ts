import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';

import {
  createControlFrame,
  decodeControlFrame,
  decodeMessage,
  encodeControlFrame,
  encodeMessage,
  SecureMessageCodec,
  type ControlFrame,
  type RemoteMessage,
} from '../vendor/dsh-protocol/index';
import {
  createNoisePrologue,
  fromBase64Url,
  generateKeyPair,
  NoiseIkSession,
  toBase64Url,
  type KeyPair,
} from '../vendor/dsh-crypto/index';

/**
 * Minimal DSH Remote v1 coordinator used only by tests.
 *
 * It implements device registration, membership-protected peer lookup, token
 * refresh/revocation, the control WebSocket and opaque relay forwarding. It
 * deliberately does NOT decrypt Relay ciphertext.
 */
export class MockCoordinator {
  readonly accountTokens = new Map<string, string>([
    ['account-a-token', 'account-a'],
    ['account-b-token', 'account-b'],
  ]);
  readonly devices = new Map<
    string,
    {
      deviceId: string;
      name: string;
      role: 'host' | 'client';
      platform: string;
      identityKey: string;
      account: string;
      membershipId: string;
      revoked: boolean;
    }
  >();
  readonly accessTokens = new Map<string, string>();
  readonly refreshTokens = new Map<string, string>();
  readonly relayCiphertexts: string[] = [];
  readonly controlFrames: ControlFrame[] = [];
  refreshCount = 0;
  refreshFailureCount = 0;
  failNextRefresh = false;
  pingCount = 0;
  heartbeatIntervalMs = 25_000;
  hostSocket: WebSocket | undefined;
  hostDeviceId: string | undefined;
  onHostRelay: ((payload: Record<string, unknown>) => void) | undefined;
  onHostHandshake: ((payload: Record<string, unknown>) => void) | undefined;
  onHostAccepted: ((payload: Record<string, unknown>) => void) | undefined;
  onHostRejected: ((payload: Record<string, unknown>) => void) | undefined;
  onHostError: ((payload: Record<string, unknown>) => void) | undefined;

  private http: Server | undefined;
  private wss: WebSocketServer | undefined;
  private port = 0;
  private tokenCounter = 0;

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get controlUrl(): string {
    return `ws://127.0.0.1:${this.port}/ws/v1/connect`;
  }

  async start(): Promise<void> {
    this.http = createServer((request, response) => {
      void this.handleHttp(request, response);
    });
    this.wss = new WebSocketServer({ server: this.http, path: '/ws/v1/connect' });
    this.wss.on('connection', (socket) => this.handleSocket(socket));
    await new Promise<void>((resolve) => {
      this.http!.listen(0, '127.0.0.1', () => resolve());
    });
    this.port = (this.http.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.wss?.close(() => resolve());
      for (const client of this.wss?.clients ?? []) client.terminate();
    });
    await new Promise<void>((resolve) => {
      this.http?.close(() => resolve());
    });
  }

  registerClient(account: string, identityKey: string, deviceId = `client-${account}`): void {
    this.devices.set(deviceId, {
      deviceId,
      name: `Phone ${account}`,
      role: 'client',
      platform: 'android',
      identityKey,
      account,
      membershipId: `membership-${account}`,
      revoked: false,
    });
  }

  revoke(deviceId: string): void {
    const device = this.devices.get(deviceId);
    if (device) device.revoked = true;
    for (const [token, id] of this.accessTokens) {
      if (id === deviceId) this.accessTokens.delete(token);
    }
  }

  async sendControl(type: string, payload: Record<string, unknown>): Promise<void> {
    await this.sendToHost(createControlFrame(type as ControlFrame['type'], payload));
  }

  async sendToHost(frame: ControlFrame): Promise<void> {
    const socket = this.hostSocket;
    if (socket === undefined) throw new Error('The host is not connected.');
    socket.send(encodeControlFrame(frame));
  }

  async deliverRelayToHost(payload: Record<string, unknown>): Promise<void> {
    await this.sendControl('relay', payload);
  }

  async deliverHandshakeToHost(payload: Record<string, unknown>): Promise<void> {
    await this.sendControl('secure.handshake', payload);
  }

  private handleSocket(socket: WebSocket): void {
    socket.on('message', (data) => {
      let frame: ControlFrame;
      try {
        frame = decodeControlFrame(String(data));
      } catch {
        socket.close(4008, 'invalid control frame');
        return;
      }
      if (frame.type === 'hello') {
        const payload = frame.payload as Record<string, unknown>;
        const token = payload.accessToken;
        const deviceId = payload.deviceId;
        const device = typeof deviceId === 'string' ? this.devices.get(deviceId) : undefined;
        if (
          typeof token !== 'string' ||
          this.accessTokens.get(token) !== deviceId ||
          device === undefined ||
          device.revoked
        ) {
          socket.send(
            encodeControlFrame(
              createControlFrame('error', { code: 'AUTH_INVALID', message: 'bad token', retryable: false })
            )
          );
          socket.close(4002, 'AUTH_INVALID');
          return;
        }
        this.hostSocket = socket;
        this.hostDeviceId = String(deviceId);
        socket.send(
          encodeControlFrame(
            createControlFrame('hello.ack', {
              protocol: 1,
              serverVersion: 'mock-1',
              connectionSessionId: 'conn-session-1',
              heartbeatIntervalMs: this.heartbeatIntervalMs,
              maxControlFrameBytes: 65_536,
              maxRelayFrameBytes: 1_048_576,
              capabilities: ['transport.relay'],
            })
          )
        );
        return;
      }
      this.controlFrames.push(frame);
      if (frame.type === 'ping') {
        this.pingCount += 1;
        const nonce = (frame.payload as { nonce?: unknown }).nonce;
        socket.send(encodeControlFrame(createControlFrame('pong', { nonce })));
        return;
      }
      if (frame.type === 'relay') {
        const payload = frame.payload as Record<string, unknown>;
        if (typeof payload.ciphertext === 'string') this.relayCiphertexts.push(payload.ciphertext);
        this.onHostRelay?.(payload);
        return;
      }
      if (frame.type === 'secure.handshake') {
        this.onHostHandshake?.(frame.payload as Record<string, unknown>);
        return;
      }
      if (frame.type === 'connect.accepted') {
        this.onHostAccepted?.(frame.payload as Record<string, unknown>);
        return;
      }
      if (frame.type === 'connect.rejected') {
        this.onHostRejected?.(frame.payload as Record<string, unknown>);
        return;
      }
      if (frame.type === 'error') {
        this.onHostError?.(frame.payload as Record<string, unknown>);
      }
    });
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', this.baseUrl);
    const body = await readBody(request);
    const bearer = (request.headers.authorization ?? '').replace(/^Bearer /, '');

    if (request.method === 'POST' && url.pathname === '/api/v1/devices/register') {
      const account = this.accountTokens.get(bearer);
      if (account === undefined) return fail(response, 401, 'AUTH_INVALID');
      const descriptor = (body as { device?: Record<string, unknown> }).device;
      if (descriptor === undefined) return fail(response, 400, 'INVALID_MESSAGE');
      const deviceId = String(descriptor.deviceId);
      if (descriptor.role !== 'host') return fail(response, 400, 'INVALID_MESSAGE');
      this.devices.set(deviceId, {
        deviceId,
        name: String(descriptor.name),
        role: 'host',
        platform: String(descriptor.platform),
        identityKey: String(descriptor.identityKey),
        account,
        membershipId: `membership-${account}`,
        revoked: false,
      });
      return ok(response, this.issueTokens(deviceId));
    }

    if (request.method === 'POST' && url.pathname === '/api/v1/auth/refresh') {
      const payload = body as { deviceId?: string; refreshToken?: string };
      if (
        typeof payload.deviceId !== 'string' ||
        typeof payload.refreshToken !== 'string' ||
        this.refreshTokens.get(payload.refreshToken) !== payload.deviceId
      ) {
        return fail(response, 401, 'AUTH_INVALID');
      }
      if (this.failNextRefresh) {
        this.failNextRefresh = false;
        this.refreshFailureCount += 1;
        return fail(response, 500, 'INTERNAL');
      }
      this.refreshTokens.delete(payload.refreshToken);
      this.refreshCount += 1;
      return ok(response, this.issueTokens(payload.deviceId));
    }

    if (request.method === 'GET' && url.pathname.startsWith('/api/v1/devices/')) {
      const hostId = this.accessTokens.get(bearer);
      const host = hostId === undefined ? undefined : this.devices.get(hostId);
      if (host === undefined || host.role !== 'host' || host.revoked) {
        return fail(response, 401, 'AUTH_INVALID');
      }
      const peerId = decodeURIComponent(url.pathname.slice('/api/v1/devices/'.length));
      const peer = this.devices.get(peerId);
      if (peer === undefined || peer.revoked || peer.account !== host.account) {
        return fail(response, 404, 'DEVICE_NOT_FOUND');
      }
      return ok(response, {
        deviceId: peer.deviceId,
        name: peer.name,
        role: peer.role,
        platform: peer.platform,
        identityKey: peer.identityKey,
        online: true,
      });
    }

    if (request.method === 'DELETE' && url.pathname === '/api/v1/devices/self') {
      const deviceId = this.accessTokens.get(bearer);
      if (deviceId !== undefined) this.revoke(deviceId);
      return ok(response, { revoked: true });
    }

    return fail(response, 404, 'NOT_FOUND');
  }

  private issueTokens(deviceId: string): Record<string, unknown> {
    const accessToken = `access-${deviceId}-${++this.tokenCounter}`;
    const refreshToken = `refresh-${deviceId}-${++this.tokenCounter}`;
    this.accessTokens.set(accessToken, deviceId);
    this.refreshTokens.set(refreshToken, deviceId);
    return {
      accessToken,
      accessTokenExpiresAt: Date.now() + 3_600_000,
      refreshToken,
      refreshTokenExpiresAt: Date.now() + 86_400_000,
    };
  }
}

export interface TestClientOptions {
  coordinator: MockCoordinator;
  clientDeviceId: string;
  clientIdentity: KeyPair;
  hostDeviceId: string;
  hostPublicKey: string;
  connectionId: string;
}

/**
 * In-process Remote Client: Noise initiator + Relay transport. It records every
 * decrypted Remote message and every control frame the coordinator forwards.
 */
export class TestClient {
  readonly events: RemoteMessage[] = [];
  readonly codecs = new SecureMessageCodec();
  readonly controls: ControlFrame[] = [];
  private readonly noise: NoiseIkSession;
  private readonly waiters = new Map<string, (message: RemoteMessage) => void>();
  online = true;

  constructor(readonly options: TestClientOptions) {
    this.noise = new NoiseIkSession({
      role: 'initiator',
      localPrivateKey: options.clientIdentity.privateKey,
      localPublicKey: options.clientIdentity.publicKey,
      remotePublicKey: options.hostPublicKey,
      prologue: createNoisePrologue(
        options.connectionId,
        options.hostDeviceId,
        options.clientDeviceId
      ),
    });
    options.coordinator.onHostHandshake = (payload) => this.onHandshake(payload);
    options.coordinator.onHostRelay = (payload) => void this.onRelay(payload);
    options.coordinator.onHostAccepted = (payload) => this.onControl('connect.accepted', payload);
    options.coordinator.onHostRejected = (payload) => this.onControl('connect.rejected', payload);
    options.coordinator.onHostError = (payload) => this.onControl('error', payload);
  }

  get complete(): boolean {
    return this.noise.complete;
  }

  async handshake(): Promise<void> {
    const message1 = this.noise.writeHandshake();
    await this.options.coordinator.deliverHandshakeToHost({
      connectionId: this.options.connectionId,
      targetDeviceId: this.options.hostDeviceId,
      step: 1,
      data: toBase64Url(message1),
    });
  }

  async send(message: RemoteMessage): Promise<void> {
    if (!this.online) return;
    for (const frame of this.codecs.encode(encodeMessage(message))) {
      const ciphertext = this.noise.encrypt(frame);
      const counter = Number(this.noise.sendingCounter() - 1n);
      await this.options.coordinator.deliverRelayToHost({
        connectionId: this.options.connectionId,
        targetDeviceId: this.options.hostDeviceId,
        counter,
        ciphertext: toBase64Url(ciphertext),
      });
    }
  }

  async request(method: string, params: unknown, timeoutMs = 5000): Promise<unknown> {
    const id = `req-${Math.random().toString(36).slice(2)}`;
    const result = new Promise<RemoteMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new Error(`Timed out waiting for ${method}.`));
      }, timeoutMs);
      this.waiters.set(id, (message) => {
        clearTimeout(timer);
        this.waiters.delete(id);
        resolve(message);
      });
    });
    await this.send({
      v: 1,
      id,
      type: 'rpc.request',
      timestamp: Date.now(),
      payload: { method, params },
    } as RemoteMessage);
    const response = await result;
    if (response.type === 'rpc.error') {
      const payload = response.payload as { code: string; message: string };
      throw new Error(`${payload.code}: ${payload.message}`);
    }
    return (response.payload as { result: unknown }).result;
  }

  async waitForEvent(
    predicate: (event: RemoteMessage) => boolean,
    timeoutMs = 5000
  ): Promise<RemoteMessage> {
    const existing = this.events.find(predicate);
    if (existing) return existing;
    return new Promise((resolve, reject) => {
      const probe = (message: RemoteMessage): void => {
        if (!predicate(message)) return;
        clearTimeout(timer);
        this.eventListeners.delete(probe);
        resolve(message);
      };
      const timer = setTimeout(() => {
        this.eventListeners.delete(probe);
        reject(new Error('Timed out waiting for event.'));
      }, timeoutMs);
      this.eventListeners.add(probe);
    });
  }

  private readonly eventListeners = new Set<(message: RemoteMessage) => void>();

  private onHandshake(payload: Record<string, unknown>): void {
    if (payload.connectionId !== this.options.connectionId) return;
    if (payload.step !== 2 || typeof payload.data !== 'string') return;
    this.noise.readHandshake(fromBase64Url(payload.data));
    this.controls.push(createControlFrame('secure.handshake', payload));
  }

  private async onRelay(payload: Record<string, unknown>): Promise<void> {
    if (payload.connectionId !== this.options.connectionId || !this.online) return;
    if (typeof payload.ciphertext !== 'string' || !this.noise.complete) return;
    const plaintext = this.noise.decrypt(fromBase64Url(payload.ciphertext));
    const message = this.codecs.decode(plaintext);
    if (message === undefined) return;
    const parsed = decodeMessage(message);
    const waiter = parsed.type === 'rpc.response' || parsed.type === 'rpc.error'
      ? this.waiters.get((parsed.payload as { requestId?: string }).requestId ?? '')
      : undefined;
    if (waiter !== undefined) {
      waiter(parsed);
      return;
    }
    this.events.push(parsed);
    for (const listener of [...this.eventListeners]) listener(parsed);
  }

  private onControl(type: string, payload: Record<string, unknown>): void {
    this.controls.push(createControlFrame(type as ControlFrame['type'], payload));
  }
}

function readBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      if (chunks.length === 0) return resolve(undefined);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve(undefined);
      }
    });
  });
}

function ok(response: ServerResponse, payload: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(payload));
}

function fail(response: ServerResponse, status: number, code: string): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(
    JSON.stringify({ error: { code, message: 'mock failure', retryable: false } })
  );
}

export function newIdentity(): KeyPair {
  return generateKeyPair();
}

export { WebSocket };
