import { type IceServer, type Peer, sdpFingerprint, usableServers } from '@copy-pasta/protocol'
import type {
  DataChannel,
  IceServer as NdIceServer,
  PeerConnection,
  RtcConfig,
} from 'node-datachannel'

// The part of node-datachannel that the agent uses, so that a test can stand in for it.
export type RtcLib = { PeerConnection: new (name: string, config: RtcConfig) => PeerConnection }

export type PeerEvents = {
  onAnswer(sdp: string): void
  onCandidate(candidate: string, mid: string): void
  onOpen(): void
  onPiece(bytes: Uint8Array): void
  onClosed(): void
}

export type DirectHost = {
  // Answers an offer from a phone. The answer comes through `onAnswer`.
  accept(offer: string, servers: IceServer[], events: PeerEvents): Peer
}

const DEFAULT_PORT = { turn: 3478, turns: 5349 }
const URL_PATTERN = /^(stun|turn|turns):([^:/?]+|\[[^\]]+\])(?::(\d+))?(?:\?transport=(udp|tcp))?$/

// libdatachannel wants TURN servers as parts, so a user name with a colon in it is not misread as part of the URL.
export function toRtcServers(servers: IceServer[]): (string | NdIceServer)[] {
  const out: (string | NdIceServer)[] = []
  for (const server of usableServers(servers)) {
    for (const url of server.urls) {
      const match = URL_PATTERN.exec(url)
      if (!match) continue
      const [, scheme, host, port, transport] = match as unknown as [
        string,
        'stun' | 'turn' | 'turns',
        string,
        string | undefined,
        string | undefined,
      ]
      if (scheme === 'stun') {
        out.push(url)
        continue
      }
      if (server.username === undefined || server.credential === undefined) continue
      out.push({
        hostname: host.replace(/^\[|\]$/g, ''),
        port: Number(port ?? DEFAULT_PORT[scheme]),
        username: server.username,
        password: server.credential,
        relayType: scheme === 'turns' ? 'TurnTls' : transport === 'tcp' ? 'TurnTcp' : 'TurnUdp',
      })
    }
  }
  return out
}

export function createRtcHost(lib: RtcLib): DirectHost {
  return {
    accept(offer, servers, events) {
      const connection = new lib.PeerConnection('copy-pasta', { iceServers: toRtcServers(servers) })
      let channel: DataChannel | undefined
      let closed = false

      function ended(): void {
        if (closed) return
        closed = true
        events.onClosed()
      }

      connection.onLocalDescription((sdp, type) => {
        if (type === 'answer' && !closed) events.onAnswer(sdp)
      })
      connection.onLocalCandidate((candidate, mid) => {
        if (!closed) events.onCandidate(candidate.replace(/^a=/, ''), mid)
      })
      connection.onStateChange((state) => {
        if (state === 'failed' || state === 'closed') ended()
      })
      connection.onDataChannel((incoming) => {
        if (channel) {
          incoming.close()
          return
        }
        channel = incoming
        incoming.onMessage((message) => {
          if (typeof message !== 'string' && !closed) events.onPiece(new Uint8Array(message))
        })
        incoming.onClosed(ended)
        incoming.onOpen(() => {
          if (!closed) events.onOpen()
        })
      })
      connection.setRemoteDescription(offer, 'offer')

      return {
        localFingerprint: () => sdpFingerprint(connection.localDescription()?.sdp ?? ''),
        remoteFingerprint() {
          const found = connection.remoteFingerprint()
          return found.algorithm === 'sha-256' ? found.value.toUpperCase() : undefined
        },
        addCandidate: (candidate, mid) => connection.addRemoteCandidate(candidate, mid),
        send(piece) {
          if (!channel?.isOpen() || !channel.sendMessageBinary(piece)) {
            throw new Error('the data channel is not open')
          }
        },
        close() {
          closed = true
          try {
            channel?.close()
            connection.close()
          } catch {
            // Already closed.
          }
        },
        async kind() {
          const pair = connection.getSelectedCandidatePair()
          return pair?.local.type === 'relay' || pair?.remote.type === 'relay' ? 'turn' : 'direct'
        },
      }
    },
  }
}
