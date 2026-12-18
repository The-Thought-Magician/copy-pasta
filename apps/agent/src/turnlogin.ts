import { createHmac } from 'node:crypto'
import type { IceServer } from '@copy-pasta/protocol'
import { loadTurn, readTurnSecret } from './turnstore.ts'

export const TURN_LOGIN_SECONDS = 600

// The home TURN server, as the laptop itself knows it: its address names and the shared secret in turn-secret.
export type OwnTurn = { urls: string[]; secret: string }

// The TURN REST API login that the server program and coturn check: the user name is `<unix expiry>:<id>` and the
// password is base64(HMAC-SHA1(secret, user name)). It is made here, for one device, only while that device is
// unlocked and paired, so a removed device cannot get one.
export function turnServer(own: OwnTurn, device: string, nowMs: number): IceServer {
  const username = `${Math.floor(nowMs / 1000) + TURN_LOGIN_SECONDS}:${device}`
  const credential = createHmac('sha1', own.secret).update(username).digest('base64')
  return { urls: own.urls, username, credential }
}

// The addresses of the server that `copypasta turn install` sets up, the same three that its instructions give Vercel.
export function ownTurnUrls(name: string): string[] {
  return [
    `turn:${name}:3478?transport=udp`,
    `turn:${name}:3478?transport=tcp`,
    `turns:${name}:443?transport=tcp`,
  ]
}

// Whether this laptop runs the home TURN server, read when asked so that a change by `copypasta turn` is seen at once.
// A missing or unreadable setting is no TURN, and the direct path goes on without it.
export async function ownTurn(dir: string): Promise<OwnTurn | undefined> {
  try {
    const [settings, secret] = await Promise.all([loadTurn(dir), readTurnSecret(dir)])
    return settings && secret ? { urls: ownTurnUrls(settings.name), secret } : undefined
  } catch {
    return undefined
  }
}
