import {
  type AgentPairing,
  agentPairing,
  decodeFrame,
  encodeControlFrame,
  encodeOffer,
  generateIdentity,
  type Offer,
  pairCode,
  type PairRequest,
  randomBytes,
  randomId,
} from '@copy-pasta/protocol'
import type { OpenTransport, TransportHandlers } from '../src/net/transport.ts'

export async function newOffer(exp: number): Promise<{ offer: Offer; text: string }> {
  const agent = await generateIdentity()
  const offer: Offer = {
    id: randomId(),
    agentKey: agent.publicKey,
    secret: randomBytes(32),
    token: 'pair-token',
    exp,
  }
  return { offer, text: encodeOffer('https://paste.example.com', offer) }
}

export class FakePairAgent {
  offer: Offer
  pairing: AgentPairing | undefined
  request: PairRequest | undefined
  code: string | undefined
  handlers: TransportHandlers | undefined
  token: string | undefined
  opens = 0
  closed = false
  failOpen: number | undefined

  constructor(offer: Offer) {
    this.offer = offer
  }

  open: OpenTransport = (token, handlers) => {
    this.opens += 1
    this.token = token
    this.handlers = handlers
    setTimeout(() => {
      if (this.failOpen === undefined) handlers.onOpen()
      else handlers.onClose(this.failOpen)
    }, 0)
    return {
      send: (bytes) => void this.receive(bytes),
      close: () => {
        this.closed = true
      },
    }
  }

  private async receive(bytes: Uint8Array): Promise<void> {
    const frame = decodeFrame(bytes)
    this.pairing = await agentPairing(this.offer)
    this.request = await this.pairing.accept(frame.kind === 0 ? frame.value : undefined)
    this.code = await pairCode(this.offer.id, this.offer.agentKey, this.request.deviceKey)
  }

  async reply(content: Parameters<AgentPairing['reply']>[0]): Promise<void> {
    const message = await this.pairing?.reply(content)
    this.handlers?.onMessage(encodeControlFrame(message ?? {}))
  }
}
