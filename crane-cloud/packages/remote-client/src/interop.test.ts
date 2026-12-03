/**
 * 跨仓库互通：云端 Noise 实现 ⇄ 桌面端 `vendor/dsh-crypto`。
 *
 * 直接引用桌面端源码，不复制实现。任何一边改了 KDF、AAD、prologue
 * 或套件名，这个测试都会失败。
 */
import { describe, expect, it } from 'vitest'
import { NoiseIkSession as DesktopNoise, createNoisePrologue as desktopPrologue } from '../../../../apps/desktop/src/remote-host/vendor/dsh-crypto/noise.js'
import { generateKeyPair as desktopKeyPair } from '../../../../apps/desktop/src/remote-host/vendor/dsh-crypto/index.js'
import { NoiseIkSession as CloudNoise, createNoisePrologue as cloudPrologue } from './noise.js'
import { generateKeyPair as cloudKeyPair } from './crypto.js'

describe('cloud ⇄ desktop Noise interop', () => {
  it('cloud initiator talks to desktop responder', () => {
    const cloud = cloudKeyPair()
    const desktop = desktopKeyPair()
    const client = new CloudNoise({
      role: 'initiator',
      localPrivateKey: cloud.privateKey,
      localPublicKey: cloud.publicKey,
      remotePublicKey: desktop.publicKey,
      prologue: cloudPrologue('interop-a', 'host-1', 'client-1'),
    })
    const host = new DesktopNoise({
      role: 'responder',
      localPrivateKey: desktop.privateKey,
      localPublicKey: desktop.publicKey,
      remotePublicKey: cloud.publicKey,
      prologue: desktopPrologue('interop-a', 'host-1', 'client-1'),
    })

    host.readHandshake(client.writeHandshake())
    client.readHandshake(host.writeHandshake())
    expect(client.complete).toBe(true)
    expect(host.complete).toBe(true)

    expect(new TextDecoder().decode(host.decrypt(client.encrypt(new TextEncoder().encode('session/new'))))).toBe('session/new')
    expect(new TextDecoder().decode(client.decrypt(host.encrypt(new TextEncoder().encode('session/update'))))).toBe('session/update')
  })

  it('desktop initiator talks to cloud responder', () => {
    const cloud = cloudKeyPair()
    const desktop = desktopKeyPair()
    const client = new DesktopNoise({
      role: 'initiator',
      localPrivateKey: desktop.privateKey,
      localPublicKey: desktop.publicKey,
      remotePublicKey: cloud.publicKey,
      prologue: desktopPrologue('interop-b', 'host-1', 'client-1'),
    })
    const host = new CloudNoise({
      role: 'responder',
      localPrivateKey: cloud.privateKey,
      localPublicKey: cloud.publicKey,
      remotePublicKey: desktop.publicKey,
      prologue: cloudPrologue('interop-b', 'host-1', 'client-1'),
    })

    host.readHandshake(client.writeHandshake())
    client.readHandshake(host.writeHandshake())
    const payload = new TextEncoder().encode('dsh/workspaceList')
    expect(new TextDecoder().decode(host.decrypt(client.encrypt(payload)))).toBe('dsh/workspaceList')
  })

  it('rejects a prologue mismatch across implementations', () => {
    const cloud = cloudKeyPair()
    const desktop = desktopKeyPair()
    const client = new CloudNoise({
      role: 'initiator',
      localPrivateKey: cloud.privateKey,
      localPublicKey: cloud.publicKey,
      remotePublicKey: desktop.publicKey,
      prologue: cloudPrologue('conn-x', 'host-1', 'client-1'),
    })
    const host = new DesktopNoise({
      role: 'responder',
      localPrivateKey: desktop.privateKey,
      localPublicKey: desktop.publicKey,
      remotePublicKey: cloud.publicKey,
      prologue: desktopPrologue('conn-y', 'host-1', 'client-1'),
    })
    expect(() => host.readHandshake(client.writeHandshake())).toThrow()
  })
})
