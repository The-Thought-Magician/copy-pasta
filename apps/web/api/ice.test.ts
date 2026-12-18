// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('api/ice', () => {
  it('exports a request handler built from the environment', async () => {
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1')
    vi.stubEnv('RELAY_SECRET', 'x'.repeat(32))
    vi.stubEnv('APP_ORIGIN', 'https://paste.example.com')
    const { default: handler } = await import('./ice.ts')
    expect(typeof handler).toBe('function')
  })

  it('fails at startup with a clear message when a variable is missing', async () => {
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1')
    vi.stubEnv('RELAY_SECRET', '')
    vi.stubEnv('APP_ORIGIN', 'https://paste.example.com')
    await expect(import('./ice.ts')).rejects.toThrow('RELAY_SECRET is not set')
  })
})
