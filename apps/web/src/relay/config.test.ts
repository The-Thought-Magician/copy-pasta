// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { loadConfig } from './config.ts'

const good = {
  REDIS_URL: 'rediss://default:pw@host:6379',
  RELAY_SECRET: 'x'.repeat(32),
  APP_ORIGIN: 'https://paste.example.com',
}

describe('loadConfig', () => {
  it('reads the three variables', () => {
    expect(loadConfig(good)).toEqual({
      redisUrl: good.REDIS_URL,
      secret: good.RELAY_SECRET,
      appOrigin: good.APP_ORIGIN,
    })
  })

  it.each(['REDIS_URL', 'RELAY_SECRET', 'APP_ORIGIN'])('names %s when it is missing', (name) => {
    const env: Record<string, string | undefined> = { ...good, [name]: undefined }
    expect(() => loadConfig(env)).toThrow(`${name} is not set`)
  })

  it('names an empty variable as missing', () => {
    expect(() => loadConfig({ ...good, APP_ORIGIN: '' })).toThrow('APP_ORIGIN is not set')
  })

  it('accepts redis:// only for loopback hosts', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      const redisUrl = `redis://:pw@${host}:6379`
      expect(loadConfig({ ...good, REDIS_URL: redisUrl }).redisUrl).toBe(redisUrl)
    }
    for (const url of [
      'redis://:pw@cache.example.com:6379',
      'redis://:pw@127.0.0.1.example.com',
      'redis://:pw@10.0.0.5',
      'http://localhost',
      'not a url',
    ]) {
      const attempt = () => loadConfig({ ...good, REDIS_URL: url })
      expect(attempt).toThrow('REDIS_URL must use rediss://')
      expect(attempt).not.toThrow(/pw|example/)
    }
  })

  it('rejects a secret under 32 bytes, counting bytes not characters', () => {
    expect(() => loadConfig({ ...good, RELAY_SECRET: 'x'.repeat(31) })).toThrow(
      'RELAY_SECRET must be at least 32 bytes',
    )
    expect(loadConfig({ ...good, RELAY_SECRET: 'é'.repeat(16) }).secret).toBe('é'.repeat(16))
  })

  it('does not put the secret or the URL in an error message', () => {
    const bad = { ...good, RELAY_SECRET: 'short-secret-value' }
    expect(() => loadConfig(bad)).not.toThrow(/short-secret-value|pw@host/)
  })

  it('rejects an origin that is not a bare http(s) origin', () => {
    for (const origin of ['paste.example.com', 'https://a.com/path', 'ftp://a.com']) {
      expect(() => loadConfig({ ...good, APP_ORIGIN: origin })).toThrow(
        'APP_ORIGIN must be an origin such as https://example.com',
      )
    }
  })
})
