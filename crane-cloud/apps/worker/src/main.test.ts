import { describe, expect, it, afterEach } from 'vitest'
import { buildTransport } from './main.js'

const REQUIRED = {
  CRANE_RELAY_URL: 'wss://relay.test/ws/v1/connect',
  CRANE_WORKER_DEVICE_ID: 'worker-1',
  CRANE_WORKER_ACCESS_TOKEN: 'device-token',
  CRANE_WORKER_PRIVATE_KEY: 'priv',
  CRANE_WORKER_PUBLIC_KEY: 'pub',
  CRANE_DEFAULT_HOST_DEVICE_ID: 'host-1',
  CRANE_API_BASE_URL: 'https://api.test',
}

const touched = Object.keys(REQUIRED)
afterEach(() => {
  for (const key of touched) delete process.env[key]
})

function setEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

describe('worker transport wiring', () => {
  it('refuses to start and names every missing variable', () => {
    setEnv({ ...REQUIRED, CRANE_WORKER_ACCESS_TOKEN: undefined, CRANE_RELAY_URL: undefined })
    expect(() => buildTransport()).toThrow(/CRANE_RELAY_URL/)
    expect(() => buildTransport()).toThrow(/CRANE_WORKER_ACCESS_TOKEN/)
  })

  it('builds a transport when the environment is complete', () => {
    setEnv(REQUIRED)
    const transport = buildTransport()
    expect(typeof transport.dispatch).toBe('function')
  })
})
