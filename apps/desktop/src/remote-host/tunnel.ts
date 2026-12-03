import {
  decodeMessage,
  encodeControlFrame,
  encodeMessage,
  SecureMessageCodec,
  type ControlFrame,
  type RemoteMessage,
} from './vendor/dsh-protocol/index';
import { createNoisePrologue, NoiseIkSession } from './vendor/dsh-crypto/index';

import type { RemoteHostLogger } from './logger';

export interface TunnelTransport {
  /** Sends one opaque Relay `relay` control frame for this connection. */
  sendCiphertext(counter: number, ciphertext: Uint8Array): Promise<void>;
  /** Reports an authenticated channel becoming unusable. */
  onClosed(reason: string): void;
}

export interface SecureTunnelOptions {
  connectionId: string;
  hostDeviceId: string;
  peerDeviceId: string;
  hostPrivateKey: string;
  hostPublicKey: string;
  peerPublicKey: string;
  transport: TunnelTransport;
  log: RemoteHostLogger;
  onMessage: (message: RemoteMessage) => Promise<void>;
}

/**
 * Noise IK responder + fragment codec for one Remote connection.
 *
 * The tunnel owns the authenticated channel only. Session/runs live in the ACP
 * bridge and are intentionally not cancelled when this object is destroyed.
 */
export class SecureTunnel {
  readonly connectionId: string;
  readonly peerDeviceId: string;
  private readonly noise: NoiseIkSession;
  private readonly codec = new SecureMessageCodec();
  private sendChain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: SecureTunnelOptions) {
    this.connectionId = options.connectionId;
    this.peerDeviceId = options.peerDeviceId;
    this.noise = new NoiseIkSession({
      role: 'responder',
      localPrivateKey: options.hostPrivateKey,
      localPublicKey: options.hostPublicKey,
      remotePublicKey: options.peerPublicKey,
      prologue: createNoisePrologue(
        options.connectionId,
        options.hostDeviceId,
        options.peerDeviceId
      ),
    });
  }

  get ready(): boolean {
    return !this.closed && this.noise.complete;
  }

  /** Client handshake step 1 in, host step 2 out. */
  acceptHandshake(handshake: Uint8Array): Uint8Array {
    this.assertOpen();
    this.noise.readHandshake(handshake);
    const reply = this.noise.writeHandshake();
    if (!this.noise.complete) {
      throw new Error('Noise IK handshake did not complete after step 1.');
    }
    return reply;
  }

  /** Used only for deterministic tests that drive the handshake manually. */
  writeHandshake(): Uint8Array {
    return this.noise.writeHandshake();
  }

  async send(message: RemoteMessage): Promise<void> {
    this.assertOpen();
    if (!this.noise.complete) throw new Error('The secure channel is not authenticated yet.');
    const frames = this.codec.encode(encodeMessage(message));
    this.sendChain = this.sendChain
      .catch(() => undefined)
      .then(async () => {
        for (const frame of frames) {
          this.assertOpen();
          const ciphertext = this.noise.encrypt(frame);
          const counter = Number(this.noise.sendingCounter() - 1n);
          if (!Number.isSafeInteger(counter) || counter < 0) {
            throw new Error('Noise transport counter overflowed.');
          }
          await this.options.transport.sendCiphertext(counter, ciphertext);
        }
      });
    return this.sendChain;
  }

  /** Processes one decrypted-peer frame. Throws on authentication failure. */
  async receive(ciphertext: Uint8Array): Promise<void> {
    this.assertOpen();
    const plaintext = this.noise.decrypt(ciphertext);
    const message = this.codec.decode(plaintext);
    if (message === undefined) return;
    const parsed = decodeMessage(message);
    await this.options.onMessage(parsed);
  }

  close(reason = 'closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.noise.destroy();
    this.codec.reset();
    this.options.transport.onClosed(reason);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('The secure channel is closed.');
  }
}

/** Encodes a Control frame exactly as the DSH Remote v1 wire requires. */
export function encodeControl(
  frame: ControlFrame,
  limits?: { maxControlFrameBytes?: number; maxRelayFrameBytes?: number }
): string {
  return encodeControlFrame(frame, limits);
}
