import { createReassembler, type DirectSignal, splitFrame } from './direct.ts'
import type { Paths } from './paths.ts'

export type Peer = {
  localFingerprint(): string | undefined
  remoteFingerprint(): string | undefined
  addCandidate(candidate: string, mid: string): void
  send(piece: Uint8Array<ArrayBuffer>): void
  close(): void
  // Whether the open connection runs straight between the two ends or through a TURN server.
  kind(): Promise<'direct' | 'turn'>
}

export type PathName = 'relay' | 'direct' | 'turn'

export type DirectLinkDeps = {
  paths: Paths
  // Sends a message over the encrypted session, which runs over the relay.
  signal(message: DirectSignal): void
  onPath(path: PathName): void
}

export type DirectLink = {
  attach(peer: Peer): void
  // The remote description is set: candidates and the fingerprint can be used.
  remoteSet(): void
  // The data channel is open.
  opened(): void
  // A message of the data channel.
  piece(bytes: Uint8Array): void
  handle(message: DirectSignal): void
  // The data channel or the connection ended, or a frame is missing.
  lost(): void
  // A frame is missing: ask the other end to use the relay, even when this end has no data channel any more.
  stalled(): void
  // The session ends: nothing is sent.
  dispose(): void
}

const MAX_QUEUED_CANDIDATES = 64

// What both ends do the same way: check the fingerprint the other end names, switch the session to the data
// channel when both ends are ready, and switch back to the relay, with a resend, when the data channel ends.
export function createDirectLink(deps: DirectLinkDeps): DirectLink {
  const { paths } = deps
  let peer: Peer | undefined
  let reassemble = createReassembler()
  let remoteIsSet = false
  let open = false
  let peerReady: string | undefined
  let switched = false
  let backed = false
  let candidates: { candidate: string; mid: string }[] = []

  function fall(tell: boolean): void {
    const mine = peer
    peer = undefined
    switched = false
    paths.useDirect(undefined)
    deps.onPath('relay')
    if (tell) deps.signal({ t: 'direct.back', next: Number(paths.next()) })
    mine?.close()
  }

  function maybeSwitch(): void {
    const mine = peer
    if (!mine || switched || !open || !remoteIsSet || peerReady === undefined) return
    if (peerReady !== mine.remoteFingerprint()) {
      fall(true)
      return
    }
    switched = true
    paths.useDirect((frame) => {
      for (const piece of splitFrame(frame)) mine.send(piece)
    })
    mine.kind().then(
      (kind) => {
        if (peer === mine) deps.onPath(kind)
      },
      () => {
        if (peer === mine) deps.onPath('direct')
      },
    )
  }

  return {
    attach(next) {
      paths.merge()
      peer = next
      reassemble = createReassembler()
      remoteIsSet = false
      open = false
      peerReady = undefined
      switched = false
      backed = false
      candidates = []
    },
    remoteSet() {
      remoteIsSet = true
      for (const { candidate, mid } of candidates) {
        try {
          peer?.addCandidate(candidate, mid)
        } catch {
          // A candidate the stack refuses is not a reason to give up.
        }
      }
      candidates = []
      maybeSwitch()
    },
    opened() {
      const mine = peer
      if (!mine) return
      const fp = mine.localFingerprint()
      if (fp === undefined) {
        fall(true)
        return
      }
      open = true
      deps.signal({ t: 'direct.ready', fp })
      maybeSwitch()
    },
    piece(bytes) {
      let frame: Uint8Array | undefined
      try {
        frame = reassemble(bytes)
      } catch {
        fall(true)
        return
      }
      if (frame) paths.receive(frame)
    },
    handle(message) {
      if (message.t === 'direct.back') {
        // One request to send frames again is enough for an attempt; more would only make the laptop send them again and again.
        if (backed) return
        backed = true
        paths.resend(BigInt(message.next))
        if (peer) fall(true)
      } else if (!peer) {
        // Nothing to do: the data channel is gone.
      } else if (message.t === 'direct.ready') {
        peerReady = message.fp
        maybeSwitch()
      } else if (!remoteIsSet) {
        if (candidates.length < MAX_QUEUED_CANDIDATES) {
          candidates.push({ candidate: message.candidate, mid: message.mid })
        }
      } else {
        try {
          peer.addCandidate(message.candidate, message.mid)
        } catch {
          // See above.
        }
      }
    },
    lost() {
      if (peer) fall(true)
    },
    stalled() {
      fall(true)
    },
    dispose() {
      fall(false)
    },
  }
}
