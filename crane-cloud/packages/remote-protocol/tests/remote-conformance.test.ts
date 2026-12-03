import { describe, expect, it } from 'vitest'
import {
  accountDeviceDescriptorSchema,
  connectAcceptedPayloadSchema,
  createControlFrame,
  decodeControlFrame,
  deviceRefreshRequestSchema,
  relayPayloadSchema,
} from '../src/index.js'

describe('vendored Remote protocol conformance', () => {
  it('accepts real Relay and connect.accepted payloads', () => {
    const relay = {
      connectionId: 'connection-1', targetDeviceId: 'host-1', counter: 0,
      ciphertext: Buffer.from('opaque-ciphertext').toString('base64url'),
    }
    expect(relayPayloadSchema.parse(relay)).toEqual(relay)
    expect(connectAcceptedPayloadSchema.parse({ connectionId: 'connection-1', parallelConnections: true })).toEqual({ connectionId: 'connection-1', parallelConnections: true })
  })
  it('does not treat Relay ciphertext as a structured object', () => {
    expect(relayPayloadSchema.safeParse({ connectionId: 'c', targetDeviceId: 'h', counter: 0, ciphertext: { plaintext: true } }).success).toBe(false)
    expect(relayPayloadSchema.safeParse({ connectionId: 'c', targetDeviceId: 'h', counter: 0, ciphertext: 'not+base64/url=' }).success).toBe(false)
  })
  it('rejects duplicate wire keys', () => {
    const frame = JSON.stringify(createControlFrame('ping', { nonce: 'nonce' }))
    expect(() => decodeControlFrame(frame.replace('"nonce":', '"nonce":"other","nonce":'))).toThrow('Invalid wire JSON.')
  })
  it('enforces UUID/ULID device identity and token bounds', () => {
    expect(deviceRefreshRequestSchema.safeParse({ deviceId: 'not-an-id', refreshToken: 'short' }).success).toBe(false)
    expect(accountDeviceDescriptorSchema.safeParse({
      deviceId: '10000000-0000-4000-8000-000000000001', name: 'host', role: 'host', platform: 'windows',
      identityKey: Buffer.alloc(32).toString('base64url'), clientVersion: '0.1.0',
    }).success).toBe(true)
  })
})
