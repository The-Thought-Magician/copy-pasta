export type RelayConfig = { redisUrl: string; secret: string; appOrigin: string }

type Env = Record<string, string | undefined>

const MIN_SECRET_BYTES = 32

function need(env: Env, name: string): string {
  const value = env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

function isOrigin(text: string): boolean {
  try {
    const url = new URL(text)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === text
  } catch {
    return false
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

function isSecureRedis(text: string): boolean {
  try {
    const url = new URL(text)
    return url.protocol === 'rediss:' || (url.protocol === 'redis:' && LOOPBACK.has(url.hostname))
  } catch {
    return false
  }
}

export function loadConfig(env: Env): RelayConfig {
  const redisUrl = need(env, 'REDIS_URL')
  const secret = need(env, 'RELAY_SECRET')
  const appOrigin = need(env, 'APP_ORIGIN')
  if (new TextEncoder().encode(secret).length < MIN_SECRET_BYTES) {
    throw new Error(`RELAY_SECRET must be at least ${MIN_SECRET_BYTES} bytes`)
  }
  if (!isSecureRedis(redisUrl)) {
    throw new Error('REDIS_URL must use rediss://, or redis:// only for localhost')
  }
  if (!isOrigin(appOrigin)) {
    throw new Error('APP_ORIGIN must be an origin such as https://example.com')
  }
  return { redisUrl, secret, appOrigin }
}
