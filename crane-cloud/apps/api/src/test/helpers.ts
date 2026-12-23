import type { AppConfig } from '../config.js'
import type { AccountDeviceDescriptor } from '@dsh-remote/protocol'

export const testConfig: AppConfig = {
  databaseUrl: 'postgres://unused',
  authSecret: 'test-secret-that-is-long-enough-for-tests',
  authUrl: 'http://127.0.0.1',
  publicUrl: 'http://127.0.0.1',
  host: '127.0.0.1',
  port: 0,
  trustedOrigins: [],
  accessTokenTtlMs: 60_000,
  refreshTokenTtlMs: 3_600_000,
  logLevel: 'fatal',
  trustProxy: false,
  magpieBaseUrl: undefined,
  magpieWebUrl: 'http://127.0.0.1:3905',
  modelCatalogFile: undefined,
  freeDailyTokenQuota: 100000,
  usdToCnyRate: 7.2,
  modelPriceDiscount: 0.8,
  adminApiKey: undefined,
  magpieWebKey: undefined,
  magpieApiKey: undefined,
  adminUser: undefined,
  adminPassword: undefined,
  loginLockout: true,
  updateAssetsDir: undefined,
  modelHealthProbeIntervalMs: 0,
}

export function testDevice(role: 'host' | 'client', deviceId: string, keyByte: number): AccountDeviceDescriptor {
  return {
    deviceId,
    name: `Test ${role}`,
    role,
    platform: role === 'host' ? 'windows' : 'android',
    identityKey: Buffer.alloc(32, keyByte).toString('base64url'),
    clientVersion: '0.1.0',
  }
}
