import { describe, expect, it } from 'vitest';

import fixture from './fixtures/noise-ik.json';

import {
  fromBase64Url,
  generateKeyPair,
  NoiseIkSession,
  toBase64Url,
} from '../vendor/dsh-crypto/index';
import { createNoisePrologue } from '../vendor/dsh-crypto/index';

type Vector = (typeof fixture)['vectors'][number];

const vector: Vector = fixture.vectors[0];

function fixedRandom(key: string): (length: number) => Uint8Array {
  const bytes = fromBase64Url(key);
  let calls = 0;
  return (length: number) => {
    calls += 1;
    if (calls > 1) throw new Error('Unexpected extra RNG call in the deterministic vector.');
    if (length !== bytes.byteLength) throw new Error('Unexpected RNG length.');
    return bytes;
  };
}

describe('vendored Noise IK conformance', () => {
  it('matches the upstream protocol v1 golden vector', () => {
    const prologue = createNoisePrologue(
      vector.prologue.connectionId,
      vector.prologue.hostDeviceId,
      vector.prologue.clientDeviceId
    );
    expect(toBase64Url(prologue)).toBe(vector.prologue.bytes);

    const initiator = new NoiseIkSession({
      role: 'initiator',
      localPrivateKey: vector.staticKeys.initiator.privateKey,
      localPublicKey: vector.staticKeys.initiator.publicKey,
      remotePublicKey: vector.staticKeys.responder.publicKey,
      prologue,
      random: fixedRandom(vector.ephemeralPrivateKeys.initiator),
    });
    const responder = new NoiseIkSession({
      role: 'responder',
      localPrivateKey: vector.staticKeys.responder.privateKey,
      localPublicKey: vector.staticKeys.responder.publicKey,
      remotePublicKey: vector.staticKeys.initiator.publicKey,
      prologue,
      random: fixedRandom(vector.ephemeralPrivateKeys.responder),
    });

    const message1 = initiator.writeHandshake(new Uint8Array(fromBase64Url(vector.handshake.message1.payload)));
    expect(toBase64Url(message1)).toBe(vector.handshake.message1.message);

    const payload1 = responder.readHandshake(message1);
    expect(toBase64Url(payload1)).toBe(vector.handshake.message1.payload);

    const message2 = responder.writeHandshake(new Uint8Array(fromBase64Url(vector.handshake.message2.payload)));
    expect(toBase64Url(message2)).toBe(vector.handshake.message2.message);
    expect(toBase64Url(initiator.readHandshake(message2))).toBe(vector.handshake.message2.payload);

    expect(initiator.complete).toBe(true);
    expect(responder.complete).toBe(true);
    expect(initiator.sendingCounter().toString()).toBe(
      vector.countersAfterHandshake.initiatorSending
    );
    expect(responder.sendingCounter().toString()).toBe(
      vector.countersAfterHandshake.responderSending
    );

    for (const step of vector.transport) {
      const sender = step.sender === 'initiator' ? initiator : responder;
      const receiver = step.sender === 'initiator' ? responder : initiator;
      const ciphertext = sender.encrypt(new Uint8Array(fromBase64Url(step.plaintext)));
      expect(toBase64Url(ciphertext)).toBe(step.ciphertext);
      expect(toBase64Url(receiver.decrypt(ciphertext))).toBe(step.plaintext);
      expect(sender.sendingCounter().toString()).toBe(
        step.countersAfter[`${step.sender}Sending` as 'initiatorSending' | 'responderSending']
      );
    }
  });

  it('fails closed when the peer static key differs from local trust', () => {
    const prologue = createNoisePrologue('conn', 'host', 'client');
    const initiator = new NoiseIkSession({
      role: 'initiator',
      localPrivateKey: vector.staticKeys.initiator.privateKey,
      localPublicKey: vector.staticKeys.initiator.publicKey,
      remotePublicKey: vector.staticKeys.responder.publicKey,
      prologue,
      random: fixedRandom(vector.ephemeralPrivateKeys.initiator),
    });
    const impostor = new NoiseIkSession({
      role: 'responder',
      localPrivateKey: vector.staticKeys.initiator.privateKey,
      localPublicKey: vector.staticKeys.initiator.publicKey,
      remotePublicKey: vector.staticKeys.initiator.publicKey,
      prologue,
      random: fixedRandom(vector.ephemeralPrivateKeys.responder),
    });

    const message1 = initiator.writeHandshake();
    // A responder with the wrong static key cannot even finish the transcript.
    expect(() => impostor.readHandshake(message1)).toThrow();
  });

  it('rejects a completed handshake that used an unpinned peer static key', () => {
    const prologue = createNoisePrologue('conn', 'host', 'client');
    const attacker = generateKeyPair();
    const initiator = new NoiseIkSession({
      role: 'initiator',
      localPrivateKey: vector.staticKeys.initiator.privateKey,
      localPublicKey: vector.staticKeys.initiator.publicKey,
      remotePublicKey: vector.staticKeys.responder.publicKey,
      prologue,
      random: fixedRandom(vector.ephemeralPrivateKeys.initiator),
    });
    const impostor = new NoiseIkSession({
      role: 'responder',
      localPrivateKey: attacker.privateKey,
      localPublicKey: attacker.publicKey,
      remotePublicKey: vector.staticKeys.initiator.publicKey,
      prologue,
      random: fixedRandom(vector.ephemeralPrivateKeys.responder),
    });

    const message1 = initiator.writeHandshake();
    // IK encrypts the first message to the pinned remote static key, so an
    // impostor cannot even read it. The failure is a cryptographic rejection
    // (CipherError) rather than the transcript-mismatch assertion.
    expect(() => impostor.readHandshake(message1)).toThrow();
    expect(initiator.complete).toBe(false);
    expect(impostor.complete).toBe(false);
  });
});
