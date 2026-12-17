import {
  createEvent,
  createRpcError,
  createRpcResponse,
  MAX_SECURE_MESSAGE_BYTES,
  type RemoteMessage,
} from './vendor/dsh-protocol/index';

import type { AcpEventName, CraneAcpPeer } from './acp/host';
import { RemoteRpcError, errorCode, isRecord } from './acp/validate';
import { HOST_LIMITS, isCraneRpcMethod } from './constants';
import type { RemoteHostLogger } from './logger';
import type { SecureTunnel } from './tunnel';

export interface RemoteRpcPeerOptions {
  connectionId: string;
  tunnel: SecureTunnel;
  acp: CraneAcpPeer;
  log: RemoteHostLogger;
  /** True once the device credential is revoked; every request then fails closed. */
  isRevoked: () => boolean;
}

/**
 * One authenticated Remote peer on top of a `SecureTunnel`.
 *
 * The router is deliberately a fixed allowlist: `agent.acp.*` maps to the Crane
 * ACP bridge and `harness.transport.describe` is the capability probe. There is
 * no generic ACP passthrough.
 */
export class RemoteRpcPeer {
  private pending = 0;
  private closed = false;
  private readonly log: RemoteHostLogger;

  constructor(private readonly options: RemoteRpcPeerOptions) {
    this.log = options.log;
    options.acp.bind((event, data) => this.publish(event, data));
  }

  get connectionId(): string {
    return this.options.connectionId;
  }

  async handle(message: RemoteMessage): Promise<void> {
    if (this.closed) return;
    if (message.type !== 'rpc.request') {
      await this.send(
        createRpcError(
          message.id,
          'INVALID_MESSAGE',
          'Only RPC requests are accepted on the Crane Remote business channel.'
        )
      );
      return;
    }
    if (!isRecord(message.payload)) {
      await this.send(createRpcError(message.id, 'INVALID_MESSAGE', 'The RPC request payload is invalid.'));
      return;
    }
    const method = message.payload.method;
    if (!isCraneRpcMethod(method)) {
      await this.send(createRpcError(message.id, 'METHOD_NOT_FOUND', 'The requested method does not exist.'));
      return;
    }
    if (this.options.isRevoked()) {
      await this.send(createRpcError(message.id, 'DEVICE_REVOKED', 'The Remote device authorization has been revoked.'));
      return;
    }
    if (this.pending >= HOST_LIMITS.maxPendingCallsPerPeer) {
      await this.send(
        createRpcError(message.id, 'RATE_LIMITED', 'Too many Remote requests are already pending.', undefined, true)
      );
      return;
    }

    this.pending += 1;
    try {
      const result = await this.dispatch(method, message.payload.params);
      const response = createRpcResponse(message.id, result);
      if (Buffer.byteLength(JSON.stringify(response), 'utf8') > MAX_SECURE_MESSAGE_BYTES) {
        await this.send(
          createRpcError(
            message.id,
            'RESPONSE_TOO_LARGE',
            'The Host response is too large for the secure Remote channel.',
            undefined,
            true
          )
        );
        return;
      }
      await this.send(response);
    } catch (error) {
      const rpcError =
        error instanceof RemoteRpcError
          ? error
          : new RemoteRpcError('ACP_ERROR', 'The Host could not complete the ACP request.');
      // 诊断：METHOD_NOT_ALLOWED 既可能是内层 method 不在白名单，也可能是
      // envelope 顶层除了 method/params 还带了额外键（host.ts 的 Object.keys 判定）。
      // 把内层 method 名 + envelope 顶层键名都拼进日志文案，便于一次复现即定位。
      let diag = '';
      if (method === 'agent.acp.call') {
        const params = message.payload.params as { method?: unknown } | undefined;
        const innerMethod = typeof params?.method === 'string' ? params.method : '(no-method)';
        const extraKeys = params
          ? Object.keys(params).filter((k) => k !== 'method' && k !== 'params')
          : [];
        diag = ` a=${innerMethod} keys=[${Object.keys(params ?? {}).join(',')}] extra=[${extraKeys.join(',')}]`;
      }
      this.log.warn(`remote RPC failed${diag}`, { method, code: rpcError.code });
      await this.send(
        createRpcError(message.id, rpcError.code, rpcError.message, rpcError.details, rpcError.retryable)
      );
    } finally {
      this.pending -= 1;
    }
  }

  async publish(event: AcpEventName, data: unknown): Promise<void> {
    if (this.closed) throw new Error('The Remote peer is closed.');
    await this.send(createEvent(event, data));
  }

  detach(): void {
    if (this.closed) return;
    this.closed = true;
    this.options.acp.detach();
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'harness.transport.describe':
        return this.options.acp.transportDescription();
      case 'agent.acp.call':
        return this.options.acp.call(params);
      case 'agent.acp.respond':
        return this.options.acp.respond(params);
      case 'agent.acp.stream.open':
        return this.options.acp.openStream(params);
      case 'agent.acp.stream.close':
        return this.options.acp.closeStream(params);
      default:
        throw new RemoteRpcError('METHOD_NOT_FOUND', 'The requested method does not exist.');
    }
  }

  private async send(message: RemoteMessage): Promise<void> {
    if (this.closed) throw new Error('The Remote peer is closed.');
    try {
      await this.options.tunnel.send(message);
    } catch (error) {
      this.log.warn('remote RPC delivery failed', { code: errorCode(error) });
      throw error;
    }
  }
}
