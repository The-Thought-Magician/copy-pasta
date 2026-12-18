// @vitest-environment node
import http from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('api/ws', () => {
  it('exports an http.Server built from the environment, without connecting', async () => {
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1')
    vi.stubEnv('RELAY_SECRET', 'x'.repeat(32))
    vi.stubEnv('APP_ORIGIN', 'https://paste.example.com')
    const { default: server } = await import('./ws.ts')
    expect(server).toBeInstanceOf(http.Server)
    expect(server.listeners('upgrade')).toHaveLength(1)
  })

  it('fails at startup with a clear message when a variable is missing', async () => {
    vi.stubEnv('REDIS_URL', '')
    vi.stubEnv('RELAY_SECRET', 'x'.repeat(32))
    vi.stubEnv('APP_ORIGIN', 'https://paste.example.com')
    await expect(import('./ws.ts')).rejects.toThrow('REDIS_URL is not set')
  })
})
