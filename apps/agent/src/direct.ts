import {
  type AgentMessage,
  createDirectLink,
  type DirectSignal,
  type IceServer,
  type PathName,
  type Paths,
  type PhoneMessage,
} from '@copy-pasta/protocol'
import { errorCode, type Logger } from './log.ts'
import type { DirectHost } from './rtc.ts'

const MAX_HELD = 64

export type DirectMessage = Extract<
  PhoneMessage,
  { t: 'direct.offer' | 'direct.ice' | 'direct.ready' | 'direct.back' | 'ice.get' }
>

export type DirectControlDeps = {
  // Absent when the laptop cannot do WebRTC, so that the feature is not listed.
  direct:
    | {
        host: DirectHost
        // For the laptop's own connection.
        servers(): Promise<IceServer[]>
        // For the phone of this session, made on the laptop.
        phoneServers(): Promise<IceServer[]>
      }
    | undefined
  paths: Paths
  // The path the session talks over changed: relay, direct or turn.
  onPath(path: PathName): void
  post(message: AgentMessage): Promise<void>
  log: Logger
}

export type DirectControl = {
  handle(message: DirectMessage): Promise<void>
  // A frame is missing.
  stalled(): void
  // The phone locked: the direct path ends, and the relay carries on.
  lock(): void
  // The session ends.
  dispose(): void
}

// The laptop answers an offer from the phone and never starts a direct path by itself.
export function createDirectControl(deps: DirectControlDeps): DirectControl {
  const { paths, post, log } = deps
  let generation = 0
  // Candidates and the fingerprint that come while the servers are still being fetched wait for the peer.
  let settling = false
  let held: DirectMessage[] = []
  const link = createDirectLink({
    paths,
    signal: (message: DirectSignal) => void post(message),
    onPath: (path) => {
      deps.onPath(path)
      log('direct.path', { path })
    },
  })

  // Fetching the servers can take a few seconds, and the session must go on answering meanwhile, so an offer runs on its own.
  async function offer(message: Extract<DirectMessage, { t: 'direct.offer' }>): Promise<void> {
    const { direct } = deps
    if (!direct) {
      await post({
        t: 'error',
        code: 'unsupported',
        message: 'this laptop cannot do that',
        re: message.re,
      })
      return
    }
    link.lost()
    generation += 1
    const mine = generation
    settling = true
    held = []
    try {
      const servers = await direct.servers()
      if (mine !== generation) return
      const peer = direct.host.accept(message.sdp, servers, {
        onAnswer: (sdp) => {
          if (mine === generation) void post({ t: 'direct.answer', re: message.re, sdp })
        },
        onCandidate: (candidate, mid) => {
          if (mine === generation) void post({ t: 'direct.ice', candidate, mid })
        },
        onOpen: () => {
          if (mine === generation) link.opened()
        },
        onPiece: (bytes) => {
          if (mine === generation) link.piece(bytes)
        },
        onClosed: () => {
          if (mine === generation) link.lost()
        },
      })
      link.attach(peer)
      link.remoteSet()
      settling = false
      for (const message of held.splice(0)) link.handle(message as DirectSignal)
    } catch (error) {
      settling = false
      log('direct.failed', { code: errorCode(error) })
      await post({
        t: 'error',
        code: 'failed',
        message: 'could not start a direct path',
        re: message.re,
      })
    }
  }

  async function servers(message: Extract<DirectMessage, { t: 'ice.get' }>): Promise<void> {
    const { direct } = deps
    if (!direct) {
      await post({
        t: 'error',
        code: 'unsupported',
        message: 'this laptop cannot do that',
        re: message.re,
      })
      return
    }
    try {
      await post({ t: 'ice.list', re: message.re, iceServers: await direct.phoneServers() })
    } catch (error) {
      log('direct.servers_failed', { code: errorCode(error) })
      await post({
        t: 'error',
        code: 'failed',
        message: 'could not make the server list',
        re: message.re,
      })
    }
  }

  return {
    async handle(message) {
      if (message.t === 'ice.get') await servers(message)
      else if (message.t === 'direct.offer') void offer(message)
      else if (settling && message.t !== 'direct.back') {
        if (held.length < MAX_HELD) held.push(message)
      } else link.handle(message)
    },
    stalled: () => link.stalled(),
    lock() {
      generation += 1
      settling = false
      held = []
      link.lost()
      paths.forget()
    },
    dispose() {
      generation += 1
      link.dispose()
      paths.close()
    },
  }
}
