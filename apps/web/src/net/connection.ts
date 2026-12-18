import type { Channel } from '@copy-pasta/protocol'
import {
  type AgentMessage,
  type Assertion,
  createPaths,
  decodeFrame,
  decodeMessage,
  encodeControlFrame,
  encodeMessage,
  FEATURES_HINT,
  type FileChunk,
  type Paths,
  type PhoneHandshake,
  type PhoneMessage,
  randomId,
  SYSTEM_HINT,
  type SystemInfo,
  startPhone,
  unlockChallenge,
} from '@copy-pasta/protocol'
import type { Credentials } from '../storage.ts'
import { retryDelay } from './backoff.ts'
import { PasskeyError } from './passkey.ts'
import { tokenExpired } from './token.ts'
import type { OpenTransport, Transport } from './transport.ts'

export type Status =
  'connecting' | 'offline' | 'locked' | 'connected' | 'identity-failed' | 'unpaired'

export type Problem = { kind: 'cancelled' | 'unsupported' | 'failed' | 'agent'; message: string }

export type Terminal = { id: string; shell: 'zsh' | 'powershell' }

export type Snapshot = {
  status: Status
  host: string
  terms: Terminal[]
  epoch: number
  unlocking: boolean
  problem: Problem | undefined
  // Set only when the laptop says what it runs on. Without it the phone offers everything, as it always did.
  system: SystemInfo | undefined
  // Set only when the laptop lists what it can do. Without it the phone asks for nothing beyond the basics.
  features: readonly string[] | undefined
}

export type Connection = {
  start(): void
  stop(): void
  subscribe(listener: () => void): () => void
  getSnapshot(): Snapshot
  onMessage(listener: (message: AgentMessage | FileChunk) => void): () => void
  unlock(): Promise<void>
  // A fresh passkey check of this device for a challenge the laptop made, as an Approve needs.
  assert(challenge: Uint8Array): Promise<Assertion>
  lock(): void
  send(message: PhoneMessage | FileChunk): boolean
  request(build: (re: string) => Extract<PhoneMessage, { re: string }>): Promise<AgentMessage>
}

export type ConnectionDeps = {
  credentials: Credentials
  open: OpenTransport
  passkeys: { assert(challenge: Uint8Array, credentialId: string): Promise<Assertion> }
  saveToken(token: string): Promise<void>
  schedule(task: () => void, ms: number): () => void
  random(): number
  now(): number
  wake(callback: (hiddenMs: number) => void): () => void
  // Told about the frame paths of each session, and with undefined when it ends. The direct path uses it.
  onPaths?(paths: Paths | undefined): void
}

export class RequestError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export class ConnectionLostError extends Error {
  constructor() {
    super('The connection to the laptop was lost.')
  }
}

type Session = {
  transport: Transport
  paths: Paths
  handshake: PhoneHandshake
  channel: Channel | undefined
  transcript: Uint8Array<ArrayBuffer> | undefined
  inbox: Promise<void>
  outbox: Promise<void>
  cancelTimeout: () => void
}

type Pending = {
  resolve(message: AgentMessage): void
  reject(error: Error): void
  cancelTimeout: () => void
}

const HANDSHAKE_MS = 15_000
const REQUEST_MS = 15_000
const GOING_AWAY = 1012
const NO_AGENT = 4404
const BAD_FRAME = 4400
const REVOKED = 4410
const REVOKED_LIMIT = 3
const SLEPT_MS = 45_000

export function createConnection(deps: ConnectionDeps): Connection {
  const { credentials } = deps
  const identity = { privateKey: credentials.deviceKey, publicKey: credentials.devicePublicKey }
  const listeners = new Set<() => void>()
  const messageListeners = new Set<(message: AgentMessage | FileChunk) => void>()
  const pending = new Map<string, Pending>()
  let snapshot: Snapshot = {
    status: 'connecting',
    host: '',
    terms: [],
    epoch: 0,
    unlocking: false,
    problem: undefined,
    system: undefined,
    features: undefined,
  }
  let asked = false
  let askedFeatures = false
  let token = credentials.token
  let session: Session | undefined
  let generation = 0
  let attempt = 0
  let revoked = 0
  let running = false
  let cancelRetry: (() => void) | undefined
  let unsubscribeWake: (() => void) | undefined

  function update(change: Partial<Snapshot>): void {
    snapshot = { ...snapshot, ...change }
    for (const listener of listeners) listener()
  }

  function closePaths(target: Session): void {
    target.paths.close()
    deps.onPaths?.(undefined)
  }

  function failPending(): void {
    for (const entry of pending.values()) {
      entry.cancelTimeout()
      entry.reject(new ConnectionLostError())
    }
    pending.clear()
  }

  function enqueue(target: Session, channel: Channel, message: PhoneMessage | FileChunk): void {
    target.outbox = target.outbox.then(async () => {
      target.paths.send(await channel.seal(encodeMessage(message)))
    })
    target.outbox.catch(() => drop(target))
  }

  function send(message: PhoneMessage | FileChunk): boolean {
    const target = session
    if (!target?.channel) return false
    enqueue(target, target.channel, message)
    return true
  }

  function retry(code: number): void {
    if (code === GOING_AWAY) {
      void connect()
      return
    }
    cancelRetry = deps.schedule(() => void connect(), retryDelay(attempt, deps.random))
    attempt += 1
  }

  function giveUp(status: 'identity-failed' | 'unpaired'): void {
    running = false
    unsubscribeWake?.()
    update({ status, unlocking: false })
  }

  function end(target: Session, code: number | 'identity'): void {
    if (target !== session) return
    session = undefined
    generation += 1
    target.cancelTimeout()
    target.transport.close()
    closePaths(target)
    failPending()
    if (code === 'identity') {
      giveUp('identity-failed')
      return
    }
    // A revoked device is closed before the laptop ever answers its hello.
    revoked = code === REVOKED && !target.channel ? revoked + 1 : 0
    if (revoked >= REVOKED_LIMIT) {
      giveUp('unpaired')
      return
    }
    update({ status: code === NO_AGENT ? 'offline' : 'connecting', unlocking: false })
    retry(code)
  }

  function drop(target: Session): void {
    end(target, BAD_FRAME)
  }

  // A frozen page can hold a socket that looks open but is dead, so start over instead of waiting for a timeout.
  function replaceSession(old: Session): void {
    session = undefined
    old.cancelTimeout()
    old.transport.close()
    closePaths(old)
    failPending()
    void connect()
  }

  function request(
    build: (re: string) => Extract<PhoneMessage, { re: string }>,
  ): Promise<AgentMessage> {
    const target = session
    const channel = target?.channel
    if (!target || !channel || snapshot.status !== 'connected') {
      return Promise.reject(new ConnectionLostError())
    }
    const re = randomId()
    return new Promise<AgentMessage>((resolve, reject) => {
      const cancelTimeout = deps.schedule(() => {
        pending.delete(re)
        reject(new RequestError('timeout', 'The laptop did not answer.'))
      }, REQUEST_MS)
      pending.set(re, { resolve, reject, cancelTimeout })
      enqueue(target, channel, build(re))
    })
  }

  function learnSystem(): void {
    if (asked) return
    asked = true
    request((re) => ({ t: 'sys.get', re })).then(
      (answer) => {
        if (answer.t === 'sys.info') {
          update({ system: { os: answer.os, power: answer.power, shells: answer.shells } })
        }
      },
      () => {
        asked = false
      },
    )
  }

  function learnFeatures(): void {
    if (askedFeatures) return
    askedFeatures = true
    request((re) => ({ t: 'features.get', re })).then(
      (answer) => {
        if (answer.t === 'features.info') update({ features: answer.features })
      },
      () => {
        askedFeatures = false
      },
    )
  }

  function dispatch(message: AgentMessage | FileChunk): void {
    if (message.t === 'ok' && message.re === SYSTEM_HINT.re) learnSystem()
    if (message.t === 'ok' && message.re === FEATURES_HINT.re) learnFeatures()
    if (message.t === 'state') {
      attempt = 0
      session?.cancelTimeout()
      if (message.token !== undefined) {
        token = message.token
        deps.saveToken(token).catch(() => {})
      }
      const status = message.unlocked ? 'connected' : 'locked'
      update({
        status,
        host: message.host,
        terms: message.terms,
        epoch:
          status === 'connected' && snapshot.status !== 'connected'
            ? snapshot.epoch + 1
            : snapshot.epoch,
        unlocking: false,
        problem: undefined,
      })
    } else if (message.t !== 'file.chunk' && 're' in message && message.re !== undefined) {
      settle(message, message.re)
    } else if (message.t === 'error') {
      update({ unlocking: false, problem: { kind: 'agent', message: message.message } })
    }
    for (const listener of messageListeners) listener(message)
  }

  function settle(message: AgentMessage, re: string): void {
    const entry = pending.get(re)
    if (!entry) return
    pending.delete(re)
    entry.cancelTimeout()
    if (message.t === 'error') entry.reject(new RequestError(message.code, message.message))
    else entry.resolve(message)
  }

  async function receive(target: Session, bytes: Uint8Array): Promise<void> {
    if (target !== session) return
    if (!target.channel) {
      const frame = decodeFrame(bytes)
      if (frame.kind !== 0) throw new Error('unexpected frame')
      let done: Awaited<ReturnType<PhoneHandshake['finish']>>
      try {
        done = await target.handshake.finish(frame.value)
      } catch {
        end(target, 'identity')
        return
      }
      target.channel = done.channel
      target.transcript = done.transcript
      target.transport.send(encodeControlFrame(done.message))
      return
    }
    dispatch(decodeMessage(await target.channel.open(bytes), 'agent'))
  }

  async function connect(): Promise<void> {
    cancelRetry?.()
    cancelRetry = undefined
    generation += 1
    const mine = generation
    if (tokenExpired(token, deps.now())) {
      giveUp('unpaired')
      return
    }
    asked = false
    askedFeatures = false
    update({
      status: snapshot.status === 'offline' ? 'offline' : 'connecting',
      unlocking: false,
      system: undefined,
      features: undefined,
    })
    let handshake: PhoneHandshake
    try {
      handshake = await startPhone(identity, credentials.agentKey, credentials.deviceId)
    } catch {
      giveUp('identity-failed')
      return
    }
    if (mine !== generation) return
    const cancelTimeout = deps.schedule(() => drop(next), HANDSHAKE_MS)
    // Frames come over the relay and, once the direct path is up, over that too.
    const paths = createPaths({
      relay: (frame) => next.transport.send(frame),
      deliver: (frame) => {
        next.inbox = next.inbox.then(() => receive(next, frame)).catch(() => drop(next))
      },
      schedule: deps.schedule,
      failed: () => drop(next),
    })
    const next: Session = {
      handshake,
      paths,
      channel: undefined,
      transcript: undefined,
      inbox: Promise.resolve(),
      outbox: Promise.resolve(),
      cancelTimeout,
      transport: deps.open(token, {
        onOpen() {
          if (next === session) next.transport.send(encodeControlFrame(handshake.hello))
        },
        onMessage(bytes) {
          next.paths.receive(bytes)
        },
        onClose(code) {
          end(next, code)
        },
      }),
    }
    session = next
    deps.onPaths?.(paths)
  }

  return {
    start() {
      running = true
      attempt = 0
      revoked = 0
      unsubscribeWake = deps.wake((hiddenMs) => {
        if (!running) return
        if (!session && cancelRetry) {
          void connect()
        } else if (session && hiddenMs >= SLEPT_MS && !snapshot.unlocking) {
          replaceSession(session)
        }
      })
      void connect()
    },
    stop() {
      running = false
      generation += 1
      cancelRetry?.()
      cancelRetry = undefined
      unsubscribeWake?.()
      session?.cancelTimeout()
      session?.transport.close()
      if (session) closePaths(session)
      session = undefined
      failPending()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => snapshot,
    onMessage(listener) {
      messageListeners.add(listener)
      return () => {
        messageListeners.delete(listener)
      }
    },
    async unlock() {
      const target = session
      if (!target?.transcript || snapshot.status !== 'locked' || snapshot.unlocking) return
      update({ unlocking: true, problem: undefined })
      try {
        const challenge = await unlockChallenge(target.transcript)
        const assertion = await deps.passkeys.assert(challenge, credentials.credentialId)
        if (target === session) send({ t: 'unlock', assertion })
      } catch (error) {
        const kind = error instanceof PasskeyError ? error.kind : 'failed'
        update({ unlocking: false, problem: { kind, message: kind } })
      }
    },
    assert: (challenge) => deps.passkeys.assert(challenge, credentials.credentialId),
    lock() {
      send({ t: 'lock' })
    },
    send,
    request,
  }
}
