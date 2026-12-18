import { type IceServer, type Peer, sdpFingerprint } from '@copy-pasta/protocol'

export type PeerEvents = {
  onCandidate(candidate: string, mid: string): void
  onOpen(): void
  onPiece(bytes: Uint8Array): void
  onClosed(): void
}

export type PhonePeer = Peer & {
  offer(): Promise<string>
  setAnswer(sdp: string): Promise<void>
}

// The hash of the certificate that the data channel's DTLS handshake really used, which Chrome and Safari can tell.
async function certificateFingerprint(connection: RTCPeerConnection): Promise<string | undefined> {
  try {
    const [cert] = connection.sctp?.transport.getRemoteCertificates() ?? []
    if (!cert) return undefined
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', cert))
    return [...digest].map((byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join(':')
  } catch {
    return undefined
  }
}

export function createBrowserPeer(
  Connection: typeof RTCPeerConnection,
  servers: IceServer[],
  events: PeerEvents,
): PhonePeer {
  const connection = new Connection({ iceServers: servers as RTCIceServer[] })
  const channel = connection.createDataChannel('cp', { ordered: true })
  channel.binaryType = 'arraybuffer'
  let remote: string | undefined
  let closed = false

  function ended(): void {
    if (closed) return
    closed = true
    events.onClosed()
  }

  connection.onicecandidate = (event) => {
    const { candidate } = event
    if (candidate && candidate.candidate !== '' && !closed) {
      events.onCandidate(candidate.candidate, candidate.sdpMid ?? '0')
    }
  }
  connection.onconnectionstatechange = () => {
    if (connection.connectionState === 'failed' || connection.connectionState === 'closed') ended()
  }
  channel.onopen = () => {
    void certificateFingerprint(connection).then((found) => {
      remote = found
      if (!closed) events.onOpen()
    })
  }
  channel.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer && !closed) events.onPiece(new Uint8Array(event.data))
  }
  channel.onclose = ended

  return {
    async offer() {
      await connection.setLocalDescription(await connection.createOffer())
      return connection.localDescription?.sdp ?? ''
    },
    setAnswer: (sdp) => connection.setRemoteDescription({ type: 'answer', sdp }),
    localFingerprint: () => sdpFingerprint(connection.localDescription?.sdp ?? ''),
    remoteFingerprint: () => remote ?? sdpFingerprint(connection.remoteDescription?.sdp ?? ''),
    addCandidate(candidate, mid) {
      connection.addIceCandidate({ candidate, sdpMid: mid }).catch(() => undefined)
    },
    send(piece) {
      if (channel.readyState !== 'open') throw new Error('the data channel is not open')
      channel.send(piece)
    },
    close() {
      closed = true
      channel.close()
      connection.close()
    },
    async kind() {
      const stats = await connection.getStats()
      let pair: RTCIceCandidatePairStats | undefined
      stats.forEach((report) => {
        if (report.type === 'transport' && report.selectedCandidatePairId) {
          pair = stats.get(report.selectedCandidatePairId)
        }
      })
      const type = (id: string | undefined): string | undefined =>
        id === undefined ? undefined : stats.get(id)?.candidateType
      const chosen = pair as RTCIceCandidatePairStats | undefined
      return type(chosen?.localCandidateId) === 'relay' ||
        type(chosen?.remoteCandidateId) === 'relay'
        ? 'turn'
        : 'direct'
    },
  }
}
