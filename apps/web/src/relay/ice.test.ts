// @vitest-environment node
import { createHmac } from 'node:crypto'
import type http from 'node:http'
import { STUN_DEFAULT, signToken } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { createIceHandler, iceServers, loadIceConfig, TURN_TTL_SECONDS, turnLogin } from './ice.ts'

const SECRET = 'r'.repeat(32)
const TURN_SECRET = 't'.repeat(24)
const config = {
  redisUrl: 'redis://127.0.0.1:1',
  secret: SECRET,
  appOrigin: 'https://paste.example.com',
}
const NOW = 1_700_000_000_000

describe('loadIceConfig', () => {
  it('uses the public STUN server and no TURN by default', () => {
    expect(loadIceConfig({})).toEqual({ stun: [STUN_DEFAULT], turnUrls: [], turnSecret: undefined })
  })

  it('takes STUN from ICE_STUN, or none', () => {
    expect(loadIceConfig({ ICE_STUN: 'stun:a.example.com:3478, stun:b.example.com' }).stun).toEqual(
      ['stun:a.example.com:3478', 'stun:b.example.com'],
    )
    expect(loadIceConfig({ ICE_STUN: 'none' }).stun).toEqual([])
  })

  it('turns TURN on only when the urls and a long enough secret are both set', () => {
    const urls =
      'turn:turn.example.com:3478?transport=udp, turns:turn.example.com:5349?transport=tcp'
    const on = loadIceConfig({ TURN_URLS: urls, TURN_SECRET })
    expect(on.turnUrls).toEqual([
      'turn:turn.example.com:3478?transport=udp',
      'turns:turn.example.com:5349?transport=tcp',
    ])
    expect(on.turnSecret).toBe(TURN_SECRET)
    expect(loadIceConfig({ TURN_URLS: urls }).turnUrls).toEqual([])
    expect(loadIceConfig({ TURN_SECRET }).turnSecret).toBeUndefined()
    expect(loadIceConfig({ TURN_URLS: urls, TURN_SECRET: 'short' }).turnSecret).toBeUndefined()
    expect(
      loadIceConfig({ TURN_URLS: 'stun:x.example.com, http://bad', TURN_SECRET }).turnUrls,
    ).toEqual([])
  })
})

describe('turnLogin', () => {
  it('gives the login that the home TURN server checks (same vector as apps/turn/creds_test.go)', async () => {
    expect(await turnLogin('0123456789abcdef0123', 'phone', 1_800_000_000_000)).toEqual({
      username: '1800000600:phone',
      credential: 'pCds8yoxxZ+JCxKKav+GvAZce28=',
    })
  })

  it('is the login coturn checks: expiry and name, then base64 HMAC-SHA1', async () => {
    const login = await turnLogin(TURN_SECRET, 'dev1', NOW)
    expect(login.username).toBe(`${NOW / 1000 + TURN_TTL_SECONDS}:dev1`)
    expect(login.credential).toBe(
      createHmac('sha1', TURN_SECRET).update(login.username).digest('base64'),
    )
  })
})

describe('iceServers', () => {
  it('lists STUN and, when set up, TURN with a login', async () => {
    const plain = await iceServers(loadIceConfig({}), 'd', NOW)
    expect(plain).toEqual([{ urls: [STUN_DEFAULT] }])
    const both = await iceServers(
      loadIceConfig({ ICE_STUN: 'none', TURN_URLS: 'turn:t.example.com:3478', TURN_SECRET }),
      'd',
      NOW,
    )
    expect(both).toHaveLength(1)
    expect(both[0]?.urls).toEqual(['turn:t.example.com:3478'])
    expect(both[0]?.username).toMatch(/^\d+:d$/)
  })
})

function call(options: {
  method?: string
  authorization?: string | undefined
  origin?: string
  turn?: boolean
}) {
  const handler = createIceHandler({
    config,
    ice: loadIceConfig(options.turn ? { TURN_URLS: 'turn:t.example.com:3478', TURN_SECRET } : {}),
    now: () => NOW,
  })
  const req = {
    method: options.method ?? 'GET',
    headers: { authorization: options.authorization, origin: options.origin },
  } as unknown as http.IncomingMessage
  let status = 0
  let headers: Record<string, unknown> = {}
  let body = ''
  const res = {
    writeHead(code: number, head: Record<string, unknown>) {
      status = code
      headers = head
    },
    end(text: string) {
      body = text
    },
  } as unknown as http.ServerResponse
  return handler(req, res).then(() => ({ status, headers, body }))
}

describe('the ice handler', () => {
  const sign = (sub: string, exp = NOW + 60_000) => signToken(SECRET, { sub, exp })

  it('gives the laptop servers with a TURN login, and never lets anyone cache them', async () => {
    const out = await call({ authorization: `Bearer ${await sign('device:laptop')}`, turn: true })
    expect(out.status).toBe(200)
    expect(out.headers['Cache-Control']).toBe('no-store')
    const parsed = JSON.parse(out.body)
    expect(parsed.iceServers).toHaveLength(2)
    expect(parsed.iceServers[1].username).toBe(`${NOW / 1000 + TURN_TTL_SECONDS}:laptop`)
  })

  it('gives a phone the STUN servers only, because the relay cannot know that it was removed', async () => {
    const out = await call({ authorization: `Bearer ${await sign('device:abc')}`, turn: true })
    expect(JSON.parse(out.body)).toEqual({ iceServers: [{ urls: [STUN_DEFAULT] }] })
  })

  it('answers with STUN only when TURN is not set up', async () => {
    const out = await call({ authorization: `Bearer ${await sign('device:abc')}` })
    expect(JSON.parse(out.body)).toEqual({ iceServers: [{ urls: [STUN_DEFAULT] }] })
  })

  it('accepts the app origin and refuses another', async () => {
    const good = `Bearer ${await sign('device:abc')}`
    expect((await call({ authorization: good, origin: config.appOrigin })).status).toBe(200)
    expect((await call({ authorization: good, origin: 'https://evil.example.com' })).status).toBe(
      403,
    )
  })

  it('refuses other methods, no token, a bad token, an expired token and a pairing token', async () => {
    const good = `Bearer ${await sign('device:abc')}`
    expect((await call({ method: 'POST', authorization: good })).status).toBe(405)
    expect((await call({})).status).toBe(401)
    expect((await call({ authorization: 'Basic x' })).status).toBe(401)
    expect((await call({ authorization: 'Bearer nope' })).status).toBe(401)
    expect(
      (await call({ authorization: `Bearer ${await sign('device:abc', NOW - 1)}` })).status,
    ).toBe(401)
    expect((await call({ authorization: `Bearer ${await sign('pair:abc')}` })).status).toBe(401)
  })
})
