import { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

interface PendingPrompt {
  socket: WebSocket;
  id: number | string;
  sessionId: string;
}

/**
 * Fake crane-engine ACP endpoint for integration tests. It speaks the same
 * JSON-RPC-over-WebSocket shape as `crane-engine serve` for the methods the
 * Remote Host uses.
 */
export class MockAcpServer {
  readonly sessions = new Map<string, { cwd: string; title: string }>([
    ['engine-session-1', { cwd: '', title: 'Existing engine session' }],
  ]);
  promptCount = 0;
  cancelCount = 0;
  holdPrompts = false;
  requirePermission = false;
  lastStopReason: string | undefined;
  lastPermissionOutcome: unknown;

  private wss: WebSocketServer | undefined;
  private pending: PendingPrompt | undefined;
  private nextPermissionId = 1000;
  private readonly permissionResolvers = new Map<number, (value: unknown) => void>();
  private socket: WebSocket | undefined;
  private url: string | undefined;

  get acpUrl(): string {
    if (this.url === undefined) throw new Error('The mock ACP server is not started.');
    return this.url;
  }

  async start(): Promise<void> {
    this.wss = new WebSocketServer({ port: 0, host: '127.0.0.1', path: '/acp' });
    this.wss.on('connection', (socket) => {
      this.socket = socket;
      socket.on('message', (data) => {
        void this.handle(JSON.parse(String(data)) as Record<string, unknown>);
      });
    });
    await new Promise<void>((resolve) => this.wss!.once('listening', () => resolve()));
    const port = (this.wss.address() as AddressInfo).port;
    this.url = `ws://127.0.0.1:${port}/acp`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      for (const client of this.wss?.clients ?? []) client.terminate();
      this.wss?.close(() => resolve());
    });
  }

  finishPrompt(stopReason = 'end_turn'): void {
    const pending = this.pending;
    if (pending === undefined) return;
    this.pending = undefined;
    this.lastStopReason = stopReason;
    this.respond(pending.socket, pending.id, { stopReason });
  }

  private async handle(message: Record<string, unknown>): Promise<void> {
    const socket = this.socket;
    if (socket === undefined) return;
    if (typeof message.method !== 'string') {
      this.handlePermissionResponse(message);
      return;
    }
    const id = message.id as number | string | undefined;
    const params = (message.params ?? {}) as Record<string, unknown>;

    switch (message.method) {
      case 'initialize':
        if (id === undefined) return;
        this.respond(socket, id, {
          protocolVersion: 1,
          agentInfo: { name: 'crane', version: 'test' },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true },
            sessionCapabilities: { list: {}, close: {} },
          },
          authMethods: [],
        });
        return;
      case 'session/new': {
        const sessionId = `engine-session-${this.sessions.size + 1}`;
        this.sessions.set(sessionId, {
          cwd: String(params.cwd ?? ''),
          title: 'New engine session',
        });
        if (id !== undefined) {
          this.respond(socket, id, {
            sessionId,
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                type: 'select',
                currentValue: 'model-a',
                options: [
                  { value: 'model-a', name: 'Model A' },
                  { value: 'model-b', name: 'Model B' },
                ],
              },
            ],
            modes: null,
          });
        }
        return;
      }
      case 'session/list': {
        if (id === undefined) return;
        const cwd = params.cwd === undefined ? '' : String(params.cwd);
        this.respond(socket, id, {
          sessions: [...this.sessions].map(([sessionId, session]) => ({
            sessionId,
            cwd: session.cwd || cwd,
            title: session.title,
            updatedAt: '2026-12-02T00:00:00.000Z',
          })),
          nextCursor: null,
        });
        return;
      }
      case 'session/load': {
        const sessionId = String(params.sessionId ?? '');
        if (id === undefined) return;
        this.notify(socket, sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'replayed history' },
        });
        this.respond(socket, id, { sessionId, configOptions: [], modes: null });
        return;
      }
      case 'session/set_mode':
      case 'session/set_config_option':
        if (id !== undefined) this.respond(socket, id, {});
        return;
      case 'session/prompt':
        await this.handlePrompt(socket, id, params);
        return;
      case 'session/cancel': {
        this.cancelCount += 1;
        const sessionId = String(params.sessionId ?? '');
        this.notify(socket, sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'cancelling' },
        });
        this.finishPrompt('cancelled');
        return;
      }
      default:
        if (id !== undefined) {
          this.respondError(socket, id, -32601, 'METHOD_NOT_FOUND');
        }
    }
  }

  private async handlePrompt(
    socket: WebSocket,
    id: number | string | undefined,
    params: Record<string, unknown>
  ): Promise<void> {
    this.promptCount += 1;
    const sessionId = String(params.sessionId ?? '');
    this.notify(socket, sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'engine reply chunk 1' },
    });

    if (this.requirePermission) {
      const outcome = await this.requestPermission(socket, sessionId);
      this.lastPermissionOutcome = outcome;
    }

    this.notify(socket, sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'engine reply chunk 2' },
    });

    if (this.holdPrompts) {
      if (id !== undefined) this.pending = { socket, id, sessionId };
      return;
    }
    if (id !== undefined) {
      this.lastStopReason = 'end_turn';
      this.respond(socket, id, { stopReason: 'end_turn' });
    }
  }

  private requestPermission(socket: WebSocket, sessionId: string): Promise<unknown> {
    const id = this.nextPermissionId++;
    return new Promise((resolve) => {
      this.permissionResolvers.set(id, resolve);
      socket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: { toolCallId: 'tool-1', title: 'Run the test suite' },
            options: [
              { optionId: 'allow-once-id', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'reject-once-id', name: 'Reject once', kind: 'reject_once' },
              { optionId: 'allow-always-id', name: 'Allow always', kind: 'allow_always' },
            ],
          },
        })
      );
    });
  }

  private handlePermissionResponse(message: Record<string, unknown>): void {
    const id = typeof message.id === 'number' ? message.id : undefined;
    if (id === undefined) return;
    const resolver = this.permissionResolvers.get(id);
    if (resolver === undefined) return;
    this.permissionResolvers.delete(id);
    const payload = message.result as { outcome?: unknown } | undefined;
    resolver(payload?.outcome);
  }

  private notify(socket: WebSocket, sessionId: string, update: Record<string, unknown>): void {
    socket.send(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update },
      })
    );
  }

  private respond(socket: WebSocket, id: number | string, result: unknown): void {
    socket.send(JSON.stringify({ jsonrpc: '2.0', id, result }));
  }

  private respondError(socket: WebSocket, id: number | string, code: number, message: string): void {
    socket.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }));
  }
}
