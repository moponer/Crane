import { describe, expect, it } from 'vitest'
import { generateKeyPair, encryptFrame, decryptFrame, deriveSharedKey, toBase64Url, fromBase64Url } from './crypto.js'
import { NoiseIkSession, createNoisePrologue, NoiseSessionError } from './noise.js'

describe('channel crypto', () => {
  it('round-trips a frame with a shared key', () => {
    const a = generateKeyPair()
    const b = generateKeyPair()
    const keyA = deriveSharedKey(a.privateKey, b.publicKey)
    const keyB = deriveSharedKey(b.privateKey, a.publicKey)
    expect(toBase64Url(keyA)).toBe(toBase64Url(keyB))

    const frame = encryptFrame(keyA, new TextEncoder().encode('hello crane'))
    expect(new TextDecoder().decode(decryptFrame(keyB, frame))).toBe('hello crane')
  })

  it('rejects a tampered frame', () => {
    const key = deriveSharedKey(generateKeyPair().privateKey, generateKeyPair().publicKey)
    const frame = encryptFrame(key, new TextEncoder().encode('secret'))
    const tampered = { ...frame, ciphertext: toBase64Url(new Uint8Array(fromBase64Url(frame.ciphertext)).fill(0)) }
    expect(() => decryptFrame(key, tampered)).toThrow()
  })

  it('base64url round-trips without padding', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252])
    expect(toBase64Url(bytes)).not.toContain('=')
    expect(Array.from(fromBase64Url(toBase64Url(bytes)))).toEqual(Array.from(bytes))
  })
})

describe('Noise IK session', () => {
  /** 完成一次 initiator/responder 握手，返回双方会话。 */
  function handshake(connectionId = 'conn-1') {
    const initiator = generateKeyPair()
    const responder = generateKeyPair()
    const prologue = createNoisePrologue(connectionId, 'host-1', 'client-1')
    const client = new NoiseIkSession({
      role: 'initiator',
      localPrivateKey: initiator.privateKey,
      localPublicKey: initiator.publicKey,
      remotePublicKey: responder.publicKey,
      prologue,
    })
    const host = new NoiseIkSession({
      role: 'responder',
      localPrivateKey: responder.privateKey,
      localPublicKey: responder.publicKey,
      remotePublicKey: initiator.publicKey,
      prologue,
    })
    return { client, host }
  }

  it('completes the handshake and exchanges transport messages', () => {
    const { client, host } = handshake()
    const first = client.writeHandshake()
    host.readHandshake(first)
    const second = host.writeHandshake()
    client.readHandshake(second)

    expect(client.complete).toBe(true)
    expect(host.complete).toBe(true)

    const ciphertext = client.encrypt(new TextEncoder().encode('session/new'))
    expect(new TextDecoder().decode(host.decrypt(ciphertext))).toBe('session/new')

    const reply = host.encrypt(new TextEncoder().encode('ok'))
    expect(new TextDecoder().decode(client.decrypt(reply))).toBe('ok')
  })

  it('lets the initiator detect an impostor responder and refuse to proceed', () => {
    const initiator = generateKeyPair()
    const responder = generateKeyPair()
    const impostor = generateKeyPair()
    const prologue = createNoisePrologue('conn-2', 'host-1', 'client-1')
    const client = new NoiseIkSession({
      role: 'initiator',
      localPrivateKey: initiator.privateKey,
      localPublicKey: initiator.publicKey,
      // 信任的是 responder，但对端实际是 impostor。
      remotePublicKey: responder.publicKey,
      prologue,
    })
    const evil = new NoiseIkSession({
      role: 'responder',
      localPrivateKey: impostor.privateKey,
      localPublicKey: impostor.publicKey,
      remotePublicKey: initiator.publicKey,
      prologue,
    })
    // Noise IK 的 IK 变体在第一条消息里就用 responder 的公钥加密，
    // 冒充者没有对应私钥，读完第一条即因 AEAD tag 校验失败被拒。
    expect(() => evil.readHandshake(client.writeHandshake())).toThrow()
  })

  it('binds the prologue so a different connection id cannot be replayed', () => {
    const initiator = generateKeyPair()
    const responder = generateKeyPair()
    const client = new NoiseIkSession({
      role: 'initiator',
      localPrivateKey: initiator.privateKey,
      localPublicKey: initiator.publicKey,
      remotePublicKey: responder.publicKey,
      prologue: createNoisePrologue('conn-a', 'host-1', 'client-1'),
    })
    const host = new NoiseIkSession({
      role: 'responder',
      localPrivateKey: responder.privateKey,
      localPublicKey: responder.publicKey,
      remotePublicKey: initiator.publicKey,
      prologue: createNoisePrologue('conn-b', 'host-1', 'client-1'),
    })
    expect(() => host.readHandshake(client.writeHandshake())).toThrow()
  })

  it('refuses to encrypt before the handshake completes', () => {
    const { client } = handshake()
    expect(() => client.encrypt(new Uint8Array([1]))).toThrow(NoiseSessionError)
  })

  it('rejects prologue inputs containing a null byte', () => {
    expect(() => createNoisePrologue('conn\0', 'host', 'client')).toThrow(TypeError)
  })
})
