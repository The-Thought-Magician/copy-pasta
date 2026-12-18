import {
  type AgentMessage,
  FEATURES_HINT,
  generateIdentity,
  type Paths,
  randomId,
  SYSTEM_HINT,
  type SystemInfo,
  unlockChallenge,
} from '@copy-pasta/protocol'
import { describe, expect, it, vi } from 'vitest'
import { type FakeAgent, newAgent } from '../../test/fake-agent.ts'
import { assertion } from '../../test/fixtures.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { makeToken, NOW, refreshedToken } from '../../test/tokens.ts'
import { until } from '../../test/until.ts'
import type { Credentials } from '../storage.ts'
import { ConnectionLostError, createConnection, RequestError } from './connection.ts'
import { PasskeyError } from './passkey.ts'

const START_TOKEN = makeToken(NOW + 60_000)

async function setup(options: { unlocked?: boolean; wrongAgent?: boolean; token?: string } = {}) {
  const { agent, phone, agentIdentity } = await newAgent()
  agent.unlocked = options.unlocked ?? false
  const wrong = await generateIdentity()
  const credentials: Credentials = {
    deviceId: 'dev1',
    deviceKey: phone.privateKey,
    devicePublicKey: phone.publicKey,
    agentKey: options.wrongAgent ? wrong.publicKey : agentIdentity.publicKey,
    credentialId: 'cred1',
    token: options.token ?? START_TOKEN,
  }
  const scheduler = new FakeScheduler()
  const passkeys = { assert: vi.fn(async () => assertion) }
  const saveToken = vi.fn(async () => {})
  let wakeCallback: ((hiddenMs: number) => void) | undefined
  const clock = { now: NOW }
  const unsubscribeWake = vi.fn()
  const onPaths = vi.fn()
  const open = vi.fn(agent.open)
  const conn = createConnection({
    credentials,
    open,
    passkeys,
    saveToken,
    schedule: scheduler.schedule,
    random: () => 1,
    now: () => clock.now,
    wake: (callback) => {
      wakeCallback = callback
      return unsubscribeWake
    },
    onPaths,
  })
  return {
    onPaths,
    agent,
    conn,
    scheduler,
    passkeys,
    saveToken,
    open,
    unsubscribeWake,
    wake: (hiddenMs = 0) => wakeCallback?.(hiddenMs),
    clock,
    status: () => conn.getSnapshot().status,
  }
}

type World = Awaited<ReturnType<typeof setup>>

const retries = (w: World) => w.scheduler.pending.filter((job) => job.ms !== 15_000)

async function fireRetry(w: World): Promise<number> {
  await until(() => retries(w).length === 1)
  const ms = retries(w)[0]?.ms ?? 0
  w.scheduler.fireMs(ms)
  return ms
}

async function connected(options: { unlocked?: boolean } = {}): Promise<World> {
  const world = await setup({ unlocked: true, ...options })
  world.conn.start()
  await until(() => world.status() === (options.unlocked === false ? 'locked' : 'connected'))
  return world
}

describe('handshake and state', () => {
  it('asserts a challenge with the passkey of this device', async () => {
    const w = await connected()
    const challenge = new Uint8Array([1, 2, 3])
    expect(await w.conn.assert(challenge)).toEqual(assertion)
    expect(w.passkeys.assert).toHaveBeenCalledWith(challenge, expect.any(String))
  })

  it('starts as connecting and shows locked when the laptop wants an unlock', async () => {
    const w = await setup()
    expect(w.status()).toBe('connecting')
    w.conn.start()
    await until(() => w.status() === 'locked')
    expect(w.conn.getSnapshot()).toMatchObject({ host: 'LAPTOP', terms: [], unlocking: false })
    expect(w.open.mock.calls[0]?.[0]).toBe(START_TOKEN)
  })

  it('shows connected straight away when the unlock is still valid', async () => {
    const w = await connected()
    expect(w.conn.getSnapshot().epoch).toBe(1)
  })

  it('keeps the new token from state and uses it next time', async () => {
    const w = await connected()
    expect(w.saveToken).toHaveBeenCalledWith(refreshedToken(1))
    w.agent.last.closeWith(1006)
    await until(() => retries(w).length > 0)
    w.scheduler.fire()
    await until(() => w.agent.opened.length === 2)
    expect(w.agent.opened[1]?.token).toBe(refreshedToken(1))
  })

  it('does not crash when the token cannot be saved', async () => {
    const w = await setup({ unlocked: true })
    w.saveToken.mockRejectedValue(new Error('disk full'))
    w.conn.start()
    await until(() => w.status() === 'connected')
  })

  it('shows the terminal list from state', async () => {
    const w = await setup({ unlocked: true })
    w.agent.terms = [{ id: randomId(), shell: 'zsh' }]
    w.conn.start()
    await until(() => w.status() === 'connected')
    expect(w.conn.getSnapshot().terms).toEqual(w.agent.terms)
  })

  it('stops and says so when the agent identity does not match', async () => {
    const w = await setup({ wrongAgent: true })
    w.conn.start()
    await until(() => w.status() === 'identity-failed')
    expect(w.agent.last.closed).toBe(true)
    expect(w.scheduler.pending.map((job) => job.ms)).toEqual([])
    w.wake()
    expect(w.agent.opened).toHaveLength(1)
  })

  it('treats a bad agent key in storage as an identity failure', async () => {
    const w = await setup()
    const bad = createConnection({
      credentials: {
        deviceId: 'dev1',
        deviceKey: (await generateIdentity()).privateKey,
        devicePublicKey: new Uint8Array(65),
        agentKey: new Uint8Array(3),
        credentialId: 'c',
        token: START_TOKEN,
      },
      open: w.agent.open,
      passkeys: w.passkeys,
      saveToken: w.saveToken,
      schedule: w.scheduler.schedule,
      random: () => 1,
      now: () => NOW,
      wake: () => () => {},
    })
    bad.start()
    await until(() => bad.getSnapshot().status === 'identity-failed')
  })

  it('drops the connection and retries when the agent sends garbage', async () => {
    const w = await connected()
    w.agent.last.sendRaw(
      new Uint8Array([
        1, 0, 0, 0, 0, 0, 0, 0, 9, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
      ]),
    )
    await until(() => w.status() === 'connecting')
    expect(w.agent.last.closed).toBe(true)
    expect(w.scheduler.pending.some((job) => job.ms === 1000)).toBe(true)
  })

  it('drops a connection whose first frame is not a handshake message', async () => {
    const w = await setup()
    w.agent.answerHello = false
    w.conn.start()
    await until(() => w.agent.opened.length === 1)
    w.agent.last.sendRaw(new Uint8Array(30).fill(1, 0, 1))
    await until(() => w.agent.last.closed)
    expect(w.status()).toBe('connecting')
  })

  it('gives up on a handshake that takes more than 15 seconds', async () => {
    const w = await setup()
    w.agent.autoState = false
    w.conn.start()
    await until(() => w.agent.opened.length === 1)
    w.scheduler.fireMs(15_000)
    expect(w.agent.last.closed).toBe(true)
    expect(w.scheduler.pending.some((job) => job.ms === 1000)).toBe(true)
  })

  it('shows an error the agent reports without a request', async () => {
    const w = await connected()
    await w.agent.last.send({ t: 'error', code: 'denied', message: 'Not allowed' })
    await until(() => w.conn.getSnapshot().problem !== undefined)
    expect(w.conn.getSnapshot().problem).toEqual({ kind: 'agent', message: 'Not allowed' })
  })
})

describe('unlock', () => {
  it('asserts the passkey over the transcript challenge and then connects', async () => {
    const w = await connected({ unlocked: false })
    const unlocking = w.conn.unlock()
    expect(w.conn.getSnapshot().unlocking).toBe(true)
    await unlocking
    await until(() => w.status() === 'connected')
    const expected = await unlockChallenge(w.agent.last.transcript ?? new Uint8Array())
    expect(w.passkeys.assert).toHaveBeenCalledWith(expected, 'cred1')
    expect(w.agent.last.messages('unlock')[0]?.assertion).toEqual(assertion)
    expect(w.conn.getSnapshot()).toMatchObject({ unlocking: false, epoch: 1 })
  })

  it('does nothing when already unlocked or while an unlock is running', async () => {
    const w = await connected()
    await w.conn.unlock()
    expect(w.passkeys.assert).not.toHaveBeenCalled()
    const locked = await connected({ unlocked: false })
    const first = locked.conn.unlock()
    await locked.conn.unlock()
    await first
    expect(locked.passkeys.assert).toHaveBeenCalledOnce()
  })

  it('does nothing before the handshake has finished', async () => {
    const w = await setup()
    await w.conn.unlock()
    expect(w.passkeys.assert).not.toHaveBeenCalled()
  })

  it.each([
    ['cancelled', new PasskeyError('cancelled')],
    ['unsupported', new PasskeyError('unsupported')],
    ['failed', new PasskeyError('failed')],
    ['failed', new Error('other')],
  ])('reports %s and lets the user try again', async (kind, error) => {
    const w = await connected({ unlocked: false })
    w.passkeys.assert.mockRejectedValueOnce(error)
    await w.conn.unlock()
    const snapshot = w.conn.getSnapshot()
    expect(snapshot.unlocking).toBe(false)
    expect(snapshot.problem?.kind).toBe(kind)
    expect(snapshot.status).toBe('locked')
    await w.conn.unlock()
    await until(() => w.status() === 'connected')
    expect(w.conn.getSnapshot().problem).toBeUndefined()
  })

  it('ignores an assertion that finishes after the connection dropped', async () => {
    const w = await connected({ unlocked: false })
    let release: (() => void) | undefined
    w.passkeys.assert.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(assertion)
        }),
    )
    const pending = w.conn.unlock()
    const session = w.agent.last
    session.closeWith(1006)
    await until(() => w.status() === 'connecting')
    release?.()
    await pending
    expect(session.messages('unlock')).toEqual([])
  })

  it('clears the unlocking flag when the agent refuses', async () => {
    const w = await connected({ unlocked: false })
    w.agent.onMessage = (message, session) => {
      if (message.t !== 'unlock') return false
      void session.send({ t: 'error', code: 'bad', message: 'Passkey refused' })
      return true
    }
    await w.conn.unlock()
    await until(() => w.conn.getSnapshot().problem?.kind === 'agent')
    expect(w.conn.getSnapshot().unlocking).toBe(false)
  })

  it('sends lock and shows locked when the laptop confirms', async () => {
    const w = await connected()
    w.conn.lock()
    await until(() => w.status() === 'locked')
    expect(w.agent.last.messages('lock')).toHaveLength(1)
  })
})

describe('reconnect', () => {
  it('retries with growing, jittered delays and resets after a success', async () => {
    const w = await connected()
    w.agent.failOpen = true
    w.agent.last.closeWith(1006)
    expect(await fireRetry(w)).toBe(1000)
    expect(await fireRetry(w)).toBe(2000)
    await until(() => retries(w).length === 1)
    w.agent.failOpen = false
    expect(await fireRetry(w)).toBe(4000)
    await until(() => w.status() === 'connected')
    expect(w.conn.getSnapshot().epoch).toBe(2)
    w.agent.last.closeWith(1006)
    await until(() => retries(w).length === 1)
    expect(retries(w)[0]?.ms).toBe(1000)
  })

  it('reconnects at once on 1012', async () => {
    const w = await connected()
    w.agent.last.closeWith(1012)
    await until(() => w.agent.opened.length === 2)
    await until(() => w.status() === 'connected')
    expect(w.scheduler.pending).toEqual([])
  })

  it('shows the laptop as offline on 4404 and backs off', async () => {
    const w = await connected()
    w.agent.last.closeWith(4404)
    await until(() => w.status() === 'offline')
    expect(w.conn.getSnapshot().host).toBe('LAPTOP')
    expect(retries(w)[0]?.ms).toBe(1000)
  })

  it.each([4400, 4410])('backs off on %s', async (code) => {
    const w = await connected()
    w.agent.last.closeWith(code)
    await until(() => retries(w).length === 1)
    expect(w.status()).toBe('connecting')
  })

  it('reconnects at once when the phone comes online or the app becomes visible', async () => {
    const w = await connected()
    w.agent.last.closeWith(4404)
    await until(() => w.status() === 'offline')
    w.wake()
    await until(() => w.agent.opened.length === 2)
    await until(() => w.status() === 'connected')
    expect(w.scheduler.pending).toEqual([])
  })

  it('ignores a wake while connected or while a connection is being made', async () => {
    const w = await connected()
    w.wake()
    expect(w.agent.opened).toHaveLength(1)
    w.agent.autoState = false
    w.agent.last.closeWith(1006)
    await until(() => retries(w).length === 1)
    w.wake()
    await until(() => w.agent.opened.length === 2)
    w.wake()
    expect(w.agent.opened).toHaveLength(2)
  })

  it('ignores a wake before start', async () => {
    const w = await setup()
    w.wake()
    expect(w.agent.opened).toHaveLength(0)
  })

  it('stops for good and releases its listeners', async () => {
    const w = await connected()
    const session = w.agent.last
    w.conn.stop()
    expect(session.closed).toBe(true)
    expect(w.unsubscribeWake).toHaveBeenCalledOnce()
    session.handlers.onClose(1006)
    w.wake()
    expect(w.scheduler.pending).toEqual([])
    expect(w.agent.opened).toHaveLength(1)
  })

  it('cancels a waiting retry on stop', async () => {
    const w = await connected()
    w.agent.last.closeWith(1006)
    await until(() => retries(w).length === 1)
    w.conn.stop()
    expect(w.scheduler.pending).toEqual([])
  })

  it('stop before start does nothing harmful', async () => {
    const w = await setup()
    w.conn.stop()
    expect(w.agent.opened).toHaveLength(0)
  })

  it('ignores messages that arrive after the connection ended', async () => {
    const w = await connected()
    const session = w.agent.last
    await session.send({ t: 'state', unlocked: false, host: 'OTHER', terms: [] })
    session.handlers.onClose(4404)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(w.conn.getSnapshot()).toMatchObject({ status: 'offline', host: 'LAPTOP' })
  })

  it('does not connect when stopped while it was getting ready', async () => {
    const w = await setup()
    w.conn.start()
    w.conn.stop()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(w.agent.opened).toHaveLength(0)
  })

  it('ignores late events from a connection it already dropped', async () => {
    const w = await connected()
    const old = w.agent.last
    old.closeWith(1006)
    await until(() => retries(w).length === 1)
    old.handlers.onOpen()
    old.handlers.onMessage(new Uint8Array([0]))
    old.handlers.onClose(1012)
    expect(w.agent.opened).toHaveLength(1)
  })
})

describe('requests', () => {
  function reply(agent: FakeAgent, build: (re: string) => AgentMessage | undefined) {
    agent.onMessage = (message, session) => {
      const re = 're' in message ? message.re : undefined
      const answer = re ? build(re) : undefined
      if (answer) void session.send(answer)
    }
  }

  it('resolves with the matching reply', async () => {
    const w = await connected()
    reply(w.agent, (re) => ({ t: 'clip.value', re, text: 'hi', secret: false }))
    const answer = await w.conn.request((re) => ({ t: 'clip.get', re }))
    expect(answer).toMatchObject({ t: 'clip.value', text: 'hi' })
    expect(w.scheduler.pending.filter((job) => job.ms === 15_000)).toEqual([])
  })

  it('rejects with the agent error', async () => {
    const w = await connected()
    reply(w.agent, (re) => ({ t: 'error', re, code: 'nope', message: 'Not today' }))
    const error = await w.conn
      .request((re) => ({ t: 'power', re, action: 'lock' }))
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RequestError)
    expect(error).toMatchObject({ code: 'nope', message: 'Not today' })
  })

  it('does not treat an error for a request as a general problem', async () => {
    const w = await connected()
    reply(w.agent, (re) => ({ t: 'error', re, code: 'nope', message: 'Not today' }))
    await w.conn.request((re) => ({ t: 'clip.get', re })).catch(() => {})
    expect(w.conn.getSnapshot().problem).toBeUndefined()
  })

  it('rejects after 15 seconds without a reply', async () => {
    const w = await connected()
    const pending = w.conn.request((re) => ({ t: 'clip.get', re }))
    await until(() => w.scheduler.pending.some((job) => job.ms === 15_000))
    w.scheduler.fireMs(15_000)
    expect(await pending.catch((e: unknown) => e)).toMatchObject({ code: 'timeout' })
  })

  it('rejects when the connection drops, and when it is not connected', async () => {
    const w = await connected()
    const pending = w.conn.request((re) => ({ t: 'clip.get', re }))
    await until(() => w.agent.last.messages('clip.get').length === 1)
    w.agent.last.closeWith(4404)
    expect(await pending.catch((e: unknown) => e)).toBeInstanceOf(ConnectionLostError)
    const again = await w.conn.request((re) => ({ t: 'clip.get', re })).catch((e: unknown) => e)
    expect(again).toBeInstanceOf(ConnectionLostError)
  })

  it('rejects when the app is stopped with a request in flight', async () => {
    const w = await connected()
    const pending = w.conn.request((re) => ({ t: 'clip.get', re }))
    w.conn.stop()
    expect(await pending.catch((e: unknown) => e)).toBeInstanceOf(ConnectionLostError)
  })

  it('passes on a reply nobody asked for without failing', async () => {
    const w = await connected()
    const seen: string[] = []
    w.conn.onMessage((m) => {
      seen.push(m.t === 'ok' ? 'ok' : m.t === 'clip.value' ? m.text : m.t)
    })
    await w.agent.last.send({ t: 'ok', re: 'unknown' })
    await w.agent.last.send({ t: 'clip.value', text: 'pushed', secret: false })
    await until(() => seen.length === 2)
    expect(seen).toEqual(['ok', 'pushed'])
  })
})

describe('system information', () => {
  const linux: SystemInfo = { os: 'linux', power: ['shutdown', 'sleep', 'lock'], shells: ['zsh'] }

  function answerSystem(agent: FakeAgent, answer: (re: string) => AgentMessage) {
    agent.onMessage = (message, session) => {
      if (message.t === 'sys.get') void session.send(answer(message.re))
      return true
    }
  }

  it('knows nothing from a laptop that sends no hint, and asks nothing', async () => {
    const w = await connected()
    expect(w.conn.getSnapshot().system).toBeUndefined()
    expect(w.agent.last.messages('sys.get')).toEqual([])
  })

  it('asks after the hint and keeps the answer', async () => {
    const w = await connected()
    answerSystem(w.agent, (re) => ({ t: 'sys.info', ...linux, re }))
    await w.agent.last.send(SYSTEM_HINT)
    await until(() => w.conn.getSnapshot().system !== undefined)
    expect(w.conn.getSnapshot().system).toEqual({
      os: 'linux',
      power: ['shutdown', 'sleep', 'lock'],
      shells: ['zsh'],
    })
  })

  it('asks once for each hint it has already answered', async () => {
    const w = await connected()
    answerSystem(w.agent, (re) => ({ t: 'sys.info', ...linux, re }))
    await w.agent.last.send(SYSTEM_HINT)
    await until(() => w.conn.getSnapshot().system !== undefined)
    await w.agent.last.send(SYSTEM_HINT)
    await w.agent.last.send({ t: 'ok', re: 'unknown' })
    expect(w.agent.last.messages('sys.get')).toHaveLength(1)
  })

  it('asks again at the next hint when the laptop did not answer well', async () => {
    const w = await connected()
    answerSystem(w.agent, (re) => ({ t: 'error', re, code: 'internal', message: 'no' }))
    await w.agent.last.send(SYSTEM_HINT)
    await until(() => w.agent.last.messages('sys.get').length === 1)
    await until(() => w.conn.getSnapshot().problem === undefined)
    answerSystem(w.agent, (re) => ({ t: 'sys.info', ...linux, re }))
    await w.agent.last.send(SYSTEM_HINT)
    await until(() => w.conn.getSnapshot().system !== undefined)
  })

  it('ignores an answer that is not system information', async () => {
    const w = await connected()
    answerSystem(w.agent, (re) => ({ t: 'ok', re }))
    await w.agent.last.send(SYSTEM_HINT)
    await until(() => w.agent.last.messages('sys.get').length === 1)
    await w.agent.last.send({ t: 'ok', re: 'later' })
    expect(w.conn.getSnapshot().system).toBeUndefined()
  })

  it('forgets it on a new connection', async () => {
    const w = await connected()
    answerSystem(w.agent, (re) => ({ t: 'sys.info', ...linux, re }))
    await w.agent.last.send(SYSTEM_HINT)
    await until(() => w.conn.getSnapshot().system !== undefined)
    w.agent.last.closeWith(1006)
    await fireRetry(w)
    await until(() => w.agent.opened.length === 2)
    expect(w.conn.getSnapshot().system).toBeUndefined()
  })
})

describe('features', () => {
  function answerFeatures(agent: FakeAgent, features: string[]) {
    agent.onMessage = (message, session) => {
      if (message.t === 'features.get') {
        void session.send({ t: 'features.info', re: message.re, features })
      }
      return true
    }
  }

  it('knows nothing from a laptop that sends no hint, and asks nothing', async () => {
    const w = await connected()
    await w.agent.last.send({ t: 'ok', re: 'unknown' })
    expect(w.conn.getSnapshot().features).toBeUndefined()
    expect(w.agent.last.messages('features.get')).toEqual([])
  })

  it('does not ask for features after only the system hint', async () => {
    const w = await connected()
    await w.agent.last.send(SYSTEM_HINT)
    await w.agent.last.send({ t: 'ok', re: 'unknown' })
    expect(w.agent.last.messages('features.get')).toEqual([])
  })

  it('asks after the hint and keeps the list, names it does not know included', async () => {
    const w = await connected()
    answerFeatures(w.agent, ['status', 'link', 'screenshot'])
    await w.agent.last.send(FEATURES_HINT)
    await until(() => w.conn.getSnapshot().features !== undefined)
    expect(w.conn.getSnapshot().features).toEqual(['status', 'link', 'screenshot'])
  })

  it('asks once however often the hint comes', async () => {
    const w = await connected()
    answerFeatures(w.agent, ['status'])
    await w.agent.last.send(FEATURES_HINT)
    await until(() => w.conn.getSnapshot().features !== undefined)
    await w.agent.last.send(FEATURES_HINT)
    await w.agent.last.send({ t: 'ok', re: 'unknown' })
    expect(w.agent.last.messages('features.get')).toHaveLength(1)
  })

  it('asks again at the next hint when the laptop did not answer well', async () => {
    const w = await connected()
    w.agent.onMessage = (message, session) => {
      if (message.t === 'features.get') {
        void session.send({ t: 'error', re: message.re, code: 'internal', message: 'no' })
      }
      return true
    }
    await w.agent.last.send(FEATURES_HINT)
    await until(() => w.agent.last.messages('features.get').length === 1)
    await until(() => w.conn.getSnapshot().problem === undefined)
    answerFeatures(w.agent, ['link'])
    await w.agent.last.send(FEATURES_HINT)
    await until(() => w.conn.getSnapshot().features !== undefined)
  })

  it('ignores an answer that is not a feature list', async () => {
    const w = await connected()
    w.agent.onMessage = (message, session) => {
      if (message.t === 'features.get') void session.send({ t: 'ok', re: message.re })
      return true
    }
    await w.agent.last.send(FEATURES_HINT)
    await until(() => w.agent.last.messages('features.get').length === 1)
    await w.agent.last.send({ t: 'ok', re: 'later' })
    expect(w.conn.getSnapshot().features).toBeUndefined()
  })

  it('forgets them on a new connection', async () => {
    const w = await connected()
    answerFeatures(w.agent, ['status'])
    await w.agent.last.send(FEATURES_HINT)
    await until(() => w.conn.getSnapshot().features !== undefined)
    w.agent.last.closeWith(1006)
    await fireRetry(w)
    await until(() => w.agent.opened.length === 2)
    expect(w.conn.getSnapshot().features).toBeUndefined()
  })
})

describe('sending and listening', () => {
  it('sends encrypted messages in order', async () => {
    const w = await connected()
    const id = randomId()
    for (const cols of [10, 11, 12]) w.conn.send({ t: 'term.resize', id, cols, rows: 5 })
    await until(() => w.agent.last.messages('term.resize').length === 3)
    expect(w.agent.last.messages('term.resize').map((m) => m.cols)).toEqual([10, 11, 12])
  })

  it('sends file chunks', async () => {
    const w = await connected()
    expect(
      w.conn.send({ t: 'file.chunk', id: randomId(), offset: 0, data: new Uint8Array([1]) }),
    ).toBe(true)
    await until(() => w.agent.last.received.length === 1)
    expect(w.agent.last.received[0]?.t).toBe('file.chunk')
  })

  it('refuses to send when there is no secure channel', async () => {
    const w = await setup()
    expect(w.conn.send({ t: 'lock' })).toBe(false)
  })

  it('drops the connection when a message cannot be sealed for it', async () => {
    const w = await connected()
    w.conn.send({ t: 'term.input', id: randomId(), data: 'x'.repeat(70_000) })
    await until(() => w.status() === 'connecting')
  })

  it('tells listeners about every agent message until they unsubscribe', async () => {
    const w = await connected()
    const seen: string[] = []
    const off = w.conn.onMessage((m) => seen.push(m.t))
    await w.agent.last.send({ t: 'term.exit', id: randomId() })
    await until(() => seen.length === 1)
    off()
    await w.agent.last.send({ t: 'term.exit', id: randomId() })
    await w.agent.last.send({ t: 'ok', re: 'x' })
    await new Promise((r) => setTimeout(r, 30))
    expect(seen).toEqual(['term.exit'])
  })

  it('tells subscribers about each change until they unsubscribe', async () => {
    const w = await setup({ unlocked: true })
    const listener = vi.fn()
    const off = w.conn.subscribe(listener)
    w.conn.start()
    await until(() => w.status() === 'connected')
    expect(listener).toHaveBeenCalled()
    off()
    listener.mockClear()
    w.conn.lock()
    await until(() => w.status() === 'locked')
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('a phone the laptop no longer accepts', () => {
  it('does not connect with a token that has expired by the local clock', async () => {
    const w = await setup()
    w.clock.now = NOW + 60_000
    w.conn.start()
    await until(() => w.status() === 'unpaired')
    expect(w.agent.opened).toHaveLength(0)
    expect(w.scheduler.pending).toEqual([])
    expect(w.unsubscribeWake).toHaveBeenCalledOnce()
    expect(w.conn.getSnapshot().unlocking).toBe(false)
  })

  it('treats a token it cannot read as expired', async () => {
    const w = await setup({ token: 'garbage' })
    w.conn.start()
    await until(() => w.status() === 'unpaired')
    expect(w.agent.opened).toHaveLength(0)
  })

  it('stops retrying when the token expires while the laptop is unreachable', async () => {
    const w = await connected()
    w.agent.last.closeWith(1006)
    await until(() => retries(w).length === 1)
    w.clock.now = NOW + 4_000_000
    await fireRetry(w)
    await until(() => w.status() === 'unpaired')
    expect(w.agent.opened).toHaveLength(1)
    expect(retries(w)).toEqual([])
  })

  it('becomes unpaired after three closes with 4410 before the laptop answered', async () => {
    const w = await setup()
    w.agent.failOpen = true
    w.agent.failOpenCode = 4410
    w.conn.start()
    await fireRetry(w)
    expect(w.status()).toBe('connecting')
    await fireRetry(w)
    await until(() => w.status() === 'unpaired')
    expect(w.agent.opened).toHaveLength(3)
    expect(retries(w)).toEqual([])
    expect(w.unsubscribeWake).toHaveBeenCalledOnce()
  })

  it('does not count a 4410 in a row that was broken by a different close', async () => {
    const w = await setup()
    w.agent.failOpen = true
    w.agent.failOpenCode = 4410
    w.conn.start()
    await fireRetry(w)
    w.agent.failOpenCode = 1006
    await fireRetry(w)
    w.agent.failOpenCode = 4410
    await fireRetry(w)
    await until(() => w.agent.opened.length === 4)
    await until(() => retries(w).length === 1)
    expect(w.status()).toBe('connecting')
  })

  it('does not count a 4410 that came after the laptop answered', async () => {
    const w = await connected()
    for (let round = 0; round < 3; round++) {
      w.agent.last.closeWith(4410)
      await fireRetry(w)
      await until(() => w.agent.opened.length === round + 2 && w.status() === 'connected')
    }
    expect(w.status()).toBe('connected')
  })

  it('tries again on request, from the beginning', async () => {
    const w = await setup({ unlocked: true })
    w.clock.now = NOW + 60_000
    w.conn.start()
    await until(() => w.status() === 'unpaired')
    w.clock.now = NOW
    w.conn.start()
    await until(() => w.status() === 'connected')
    expect(w.agent.opened).toHaveLength(1)
  })

  it('is not woken by the app coming to the front', async () => {
    const w = await setup()
    w.clock.now = NOW + 60_000
    w.conn.start()
    await until(() => w.status() === 'unpaired')
    w.wake(100_000)
    expect(w.agent.opened).toHaveLength(0)
  })
})

describe('a phone that slept', () => {
  it('replaces the session at once when the app returns after 45 seconds hidden', async () => {
    const w = await connected()
    const old = w.agent.last
    w.wake(45_000)
    expect(old.closed).toBe(true)
    expect(w.status()).toBe('connecting')
    await until(() => w.agent.opened.length === 2)
    await until(() => w.status() === 'connected')
    expect(w.conn.getSnapshot().epoch).toBe(2)
    expect(w.scheduler.pending).toEqual([])
  })

  it('fails requests that were waiting on the old session', async () => {
    const w = await connected()
    w.agent.onMessage = () => true
    const pending = w.conn.request((re) => ({ t: 'clip.get', re })).catch((e: unknown) => e)
    w.wake(60_000)
    expect(await pending).toBeInstanceOf(ConnectionLostError)
  })

  it('leaves the session alone after a shorter absence', async () => {
    const w = await connected()
    w.wake(44_999)
    expect(w.agent.opened).toHaveLength(1)
    expect(w.status()).toBe('connected')
  })

  it('does not replace the session while a passkey prompt is open', async () => {
    const w = await connected({ unlocked: false })
    w.passkeys.assert.mockImplementation(() => new Promise(() => {}))
    void w.conn.unlock()
    await until(() => w.conn.getSnapshot().unlocking)
    w.wake(120_000)
    expect(w.agent.opened).toHaveLength(1)
    expect(w.status()).toBe('locked')
  })

  it('does not start a second connection while one is being made', async () => {
    const w = await setup()
    w.agent.autoState = false
    w.conn.start()
    await until(() => w.agent.opened.length === 1)
    w.wake(60_000)
    await until(() => w.agent.opened.length === 2)
    expect(w.agent.opened).toHaveLength(2)
  })
})

describe('the frame paths', () => {
  const current = (w: World): Paths => {
    const paths = w.onPaths.mock.calls.findLast((call) => call[0] !== undefined)?.[0]
    if (!paths) throw new Error('no paths')
    return paths
  }

  it('hands them over with each session and takes them back when it ends', async () => {
    const w = await connected()
    expect(w.onPaths).toHaveBeenCalledTimes(1)
    expect(current(w).active()).toBe('relay')
    w.agent.last.closeWith(1006)
    await until(() => w.onPaths.mock.calls.length === 2)
    expect(w.onPaths.mock.calls[1]).toEqual([undefined])
  })

  it('takes them back on stop and when a slept phone replaces the session', async () => {
    const w = await connected()
    w.wake(120_000)
    await until(() => w.agent.opened.length === 2)
    expect(w.onPaths.mock.calls.some((call) => call[0] === undefined)).toBe(true)
    const before = w.onPaths.mock.calls.length
    w.conn.stop()
    expect(w.onPaths.mock.calls.length).toBe(before + 1)
    expect(w.onPaths.mock.calls.at(-1)).toEqual([undefined])
    w.conn.stop()
    expect(w.onPaths.mock.calls.length).toBe(before + 1)
  })

  it('sends over the direct path once one is set, and the relay again after', async () => {
    const w = await connected()
    const direct: Uint8Array[] = []
    current(w).useDirect((frame) => {
      direct.push(frame)
      w.agent.last.receive(frame)
    })
    w.conn.send({ t: 'lock' })
    await until(() => direct.length === 1)
    await until(() => w.agent.last.received.length === 1)
    current(w).useDirect(undefined)
    w.conn.send({ t: 'lock' })
    await until(() => w.agent.last.received.length === 2)
    expect(direct).toHaveLength(1)
  })

  it('ends the session when too many frames wait for a missing one', async () => {
    const w = await connected()
    const paths = current(w)
    paths.merge()
    for (let i = 0; i < 257; i++) {
      const frame = new Uint8Array(30)
      frame[0] = 1
      new DataView(frame.buffer).setBigUint64(1, BigInt(1000 + i))
      paths.receive(frame)
    }
    await until(() => w.status() === 'connecting')
  })
})
