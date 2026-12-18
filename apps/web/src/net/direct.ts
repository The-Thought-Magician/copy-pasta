import {
  type AgentMessage,
  createDirectLink,
  type DirectLink,
  FEATURE_DIRECT,
  FEATURE_ICE,
  fetchIceServers,
  type IceServer,
  type Paths,
  usableServers,
} from '@copy-pasta/protocol'
import type { Connection } from './connection.ts'
import { setPath } from './path.ts'
import { createBrowserPeer, type PeerEvents, type PhonePeer } from './rtc.ts'

export type DirectDeps = {
  conn: Pick<Connection, 'subscribe' | 'getSnapshot' | 'onMessage' | 'send' | 'request'>
  // The frame paths of the current session, which the connection hands over.
  paths(): Paths | undefined
  servers(): Promise<IceServer[]>
  // Undefined when this browser has no WebRTC.
  createPeer(servers: IceServer[], events: PeerEvents): PhonePeer | undefined
  schedule(task: () => void, ms: number): () => void
}

// Start a little after unlock, so that the first requests of the screen are not delayed by the setup.
export const START_MS = 1500
export const OPEN_MS = 20_000
export const RETRY_MS = 30_000
const MAX_ATTEMPTS = 3

const isSignal = (
  message: AgentMessage | { t: string },
): message is Extract<AgentMessage, { t: 'direct.ice' | 'direct.ready' | 'direct.back' }> =>
  message.t === 'direct.ice' || message.t === 'direct.ready' || message.t === 'direct.back'

// The phone starts a direct path once it is unlocked and the laptop lists `direct`, and never when the laptop does not.
// If it ends, the relay carries on, and it tries again a few times.
export function startDirect(deps: DirectDeps): { stop(): void } {
  const { conn, schedule } = deps
  let link: DirectLink | undefined
  let cancel: (() => void) | undefined
  let attempts = 0
  let live = false
  let switched = false

  function clear(): void {
    cancel?.()
    cancel = undefined
  }

  function again(): void {
    clear()
    if (!live || attempts >= MAX_ATTEMPTS) return
    cancel = schedule(() => void begin(), RETRY_MS)
  }

  function gone(): void {
    link?.lost()
    link = undefined
    switched = false
    setPath('relay')
  }

  // The laptop makes the list, with a TURN login for this phone, while it is unlocked. Without that feature, or when the
  // laptop does not answer, the relay's list is used: public STUN servers only.
  async function serverList(): Promise<IceServer[]> {
    if (conn.getSnapshot().features?.includes(FEATURE_ICE)) {
      try {
        const answer = await conn.request((re) => ({ t: 'ice.get', re }))
        if (answer.t === 'ice.list') return answer.iceServers
      } catch {
        // The relay's list is the fallback.
      }
    }
    return deps.servers()
  }

  async function begin(): Promise<void> {
    clear()
    const paths = deps.paths()
    if (!paths || !live) return
    attempts += 1
    switched = false
    const mine = createDirectLink({
      paths,
      signal: (message) => void conn.send(message),
      onPath: (path) => {
        switched = path !== 'relay'
        setPath(path)
        if (!switched) again()
      },
    })
    link = mine
    paths.onStall(() => mine.stalled())
    const servers = usableServers(await serverList())
    const peer = link === mine ? deps.createPeer(servers, events(mine)) : undefined
    if (!peer) return
    mine.attach(peer)
    cancel = schedule(() => {
      if (!switched) mine.lost()
    }, OPEN_MS)
    try {
      const sdp = await peer.offer()
      const answer = await conn.request((re) => ({ t: 'direct.offer', re, sdp }))
      if (answer.t === 'direct.answer' && link === mine) {
        await peer.setAnswer(answer.sdp)
        mine.remoteSet()
      }
    } catch {
      mine.lost()
    }
  }

  function events(mine: DirectLink): PeerEvents {
    const current = () => link === mine
    return {
      onCandidate(candidate, mid) {
        if (current()) conn.send({ t: 'direct.ice', candidate, mid })
      },
      onOpen() {
        if (current()) mine.opened()
      },
      onPiece(bytes) {
        if (current()) mine.piece(bytes)
      },
      onClosed() {
        if (current()) mine.lost()
      },
    }
  }

  function sync(): void {
    const snapshot = conn.getSnapshot()
    const wanted =
      snapshot.status === 'connected' && snapshot.features?.includes(FEATURE_DIRECT) === true
    if (wanted && !live) {
      live = true
      attempts = 0
      clear()
      cancel = schedule(() => void begin(), START_MS)
    } else if (!wanted && live) {
      live = false
      clear()
      gone()
    }
  }

  const unsubscribe = conn.subscribe(sync)
  const unlisten = conn.onMessage((message) => {
    if (!isSignal(message)) return
    if (link) link.handle(message)
    // The laptop may still be sending its lost frames again after this end gave up its link.
    else if (message.t === 'direct.back') deps.paths()?.resend(BigInt(message.next))
  })
  sync()

  return {
    stop() {
      unsubscribe()
      unlisten()
      live = false
      clear()
      gone()
    },
  }
}

// Where the connection leaves the frame paths of the session it is in, for the direct path to pick up.
export function pathsHolder(): { set(paths: Paths | undefined): void; get(): Paths | undefined } {
  let current: Paths | undefined
  return {
    set(paths) {
      current = paths
    },
    get: () => current,
  }
}

// The browser's own pieces: the ICE servers from the relay, with the newest token of the device, and a WebRTC connection.
export function browserDirectDeps(
  win: Pick<Window & typeof globalThis, 'fetch' | 'RTCPeerConnection' | 'location'>,
  store: { load(): Promise<{ token: string } | undefined> },
  startToken: string,
): Pick<DirectDeps, 'servers' | 'createPeer'> {
  return {
    servers: async () =>
      fetchIceServers(
        (url, init) => win.fetch(url, init),
        win.location.origin,
        (await store.load())?.token ?? startToken,
      ),
    createPeer: (servers, events) =>
      win.RTCPeerConnection ? createBrowserPeer(win.RTCPeerConnection, servers, events) : undefined,
  }
}
