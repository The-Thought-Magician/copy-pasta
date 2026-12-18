import type http from 'node:http'
import { type IceServer, STUN_DEFAULT, utf8, verifyToken } from '@copy-pasta/protocol'
import type { RelayConfig } from './config.ts'

export type IceConfig = { stun: string[]; turnUrls: string[]; turnSecret: string | undefined }

type Env = Record<string, string | undefined>

// How long a TURN login works. The phone and the laptop ask again for every new connection.
export const TURN_TTL_SECONDS = 600
const MIN_TURN_SECRET = 16
const SERVER_URL = /^(stun|turn|turns):[^\s,]{1,200}$/

function list(text: string | undefined): string[] {
  return (text ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => SERVER_URL.test(part))
    .slice(0, 8)
}

// STUN defaults to the public Google server; ICE_STUN replaces it, and "none" turns it off.
// TURN is used only when both TURN_URLS and TURN_SECRET are set, so a missing variable breaks nothing.
export function loadIceConfig(env: Env): IceConfig {
  const stun = env.ICE_STUN === 'none' ? [] : env.ICE_STUN ? list(env.ICE_STUN) : [STUN_DEFAULT]
  const turnUrls = list(env.TURN_URLS).filter((url) => !url.startsWith('stun:'))
  const secret = env.TURN_SECRET
  const usable = turnUrls.length > 0 && secret !== undefined && secret.length >= MIN_TURN_SECRET
  return { stun, turnUrls: usable ? turnUrls : [], turnSecret: usable ? secret : undefined }
}

// The "TURN REST API" login that coturn checks with use-auth-secret: the user name is the expiry time and a name,
// the password is base64(HMAC-SHA1(secret, user name)).
export async function turnLogin(
  secret: string,
  device: string,
  now: number,
): Promise<{ username: string; credential: string }> {
  const username = `${Math.floor(now / 1000) + TURN_TTL_SECONDS}:${device}`
  const key = await crypto.subtle.importKey(
    'raw',
    utf8(secret),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  )
  const mac = await crypto.subtle.sign('HMAC', key, utf8(username))
  return { username, credential: Buffer.from(mac).toString('base64') }
}

export const LAPTOP_SUB = 'device:laptop'
export async function iceServers(
  config: IceConfig,
  device: string,
  now: number,
): Promise<IceServer[]> {
  const servers: IceServer[] = config.stun.length > 0 ? [{ urls: config.stun }] : []
  if (config.turnSecret !== undefined) {
    servers.push({ urls: config.turnUrls, ...(await turnLogin(config.turnSecret, device, now)) })
  }
  return servers
}

function bearer(header: string | undefined): string | undefined {
  return header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined
}

export function createIceHandler(options: {
  config: RelayConfig
  ice: IceConfig
  now?: () => number
}): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> {
  const now = options.now ?? Date.now
  return async (req, res) => {
    const answer = (status: number, body = ''): void => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
      })
      res.end(body)
    }
    if (req.method !== 'GET') return answer(405)
    if (req.headers.origin !== undefined && req.headers.origin !== options.config.appOrigin) {
      return answer(403)
    }
    const claims = await verifyToken(
      options.config.secret,
      bearer(req.headers.authorization),
      now(),
    )
    // Only the laptop gets a TURN login from here. The relay cannot tell that a phone was removed, and the token of a
    // removed phone stays valid for months, so a phone gets the STUN servers only and asks the laptop for a TURN login.
    const laptop = claims?.sub === LAPTOP_SUB
    if (!laptop && !claims?.sub.startsWith('device:')) return answer(401)
    const config = laptop ? options.ice : { ...options.ice, turnSecret: undefined }
    answer(200, JSON.stringify({ iceServers: await iceServers(config, 'laptop', now()) }))
  }
}
