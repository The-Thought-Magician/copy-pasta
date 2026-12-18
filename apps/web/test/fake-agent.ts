import {
  type AgentMessage,
  answerHello,
  type Channel,
  decodeFrame,
  decodeMessage,
  encodeControlFrame,
  encodeMessage,
  type FileChunk,
  generateIdentity,
  type Identity,
  type PhoneMessage,
} from '@copy-pasta/protocol'
import type { OpenTransport, TransportHandlers } from '../src/net/transport.ts'
import { refreshedToken } from './tokens.ts'

export type Received = PhoneMessage | FileChunk

export class AgentSession {
  channel: Channel | undefined
  transcript: Uint8Array | undefined
  received: Received[] = []
  closed = false
  token: string
  handlers: TransportHandlers
  private handshake: Awaited<ReturnType<typeof answerHello>> | undefined
  private chain: Promise<void> = Promise.resolve()
  readonly agent: FakeAgent

  constructor(agent: FakeAgent, token: string, handlers: TransportHandlers) {
    this.agent = agent
    this.token = token
    this.handlers = handlers
  }

  receive(bytes: Uint8Array): void {
    this.chain = this.chain.then(() => this.process(bytes))
  }

  private async process(bytes: Uint8Array): Promise<void> {
    if (!this.channel) return this.handshakeStep(bytes)
    const message = decodeMessage(await this.channel.open(bytes), 'phone')
    this.received.push(message)
    if (!this.agent.onMessage?.(message, this)) this.defaults(message)
  }

  private async handshakeStep(bytes: Uint8Array): Promise<void> {
    const frame = decodeFrame(bytes)
    if (frame.kind !== 0 || !this.agent.answerHello) return
    if (!this.handshake) {
      this.handshake = await answerHello(this.agent.identity, this.agent.deviceKey, frame.value)
      this.sendRaw(encodeControlFrame(this.handshake.welcome))
      return
    }
    const done = await this.handshake.finish(frame.value)
    this.channel = done.channel
    this.transcript = done.transcript
    this.agent.sessions.push(this)
    if (this.agent.autoState) await this.pushState()
  }

  private defaults(message: Received): void {
    if (message.t === 'unlock') {
      this.agent.unlocked = true
      void this.pushState()
    }
    if (message.t === 'lock') {
      this.agent.unlocked = false
      void this.pushState()
    }
  }

  sendRaw(bytes: Uint8Array): void {
    setTimeout(() => this.handlers.onMessage(bytes), 0)
  }

  async send(message: AgentMessage | FileChunk): Promise<void> {
    if (!this.channel) throw new Error('no channel')
    this.sendRaw(await this.channel.seal(encodeMessage(message)))
  }

  pushState(): Promise<void> {
    const agent = this.agent
    return this.send(
      agent.unlocked
        ? {
            t: 'state',
            unlocked: true,
            host: agent.host,
            terms: agent.terms,
            token: agent.nextToken(),
          }
        : { t: 'state', unlocked: false, host: agent.host, terms: agent.terms },
    )
  }

  closeWith(code: number): void {
    this.closed = true
    setTimeout(() => this.handlers.onClose(code), 0)
  }

  messages<T extends Received['t']>(t: T): Extract<Received, { t: T }>[] {
    return this.received.filter((m): m is Extract<Received, { t: T }> => m.t === t)
  }
}

export class FakeAgent {
  identity: Identity
  deviceKey: Uint8Array
  sessions: AgentSession[] = []
  opened: { token: string; session: AgentSession }[] = []
  unlocked = false
  autoState = true
  // False: the agent never answers the phone's hello, so the test decides what the phone gets first.
  answerHello = true
  host = 'LAPTOP'
  terms: { id: string; shell: 'zsh' | 'powershell' }[] = []
  tokens = 0
  onMessage: ((message: Received, session: AgentSession) => boolean | undefined) | undefined
  failOpen = false
  failOpenCode = 1006

  constructor(identity: Identity, deviceKey: Uint8Array) {
    this.identity = identity
    this.deviceKey = deviceKey
  }

  nextToken(): string {
    this.tokens += 1
    return refreshedToken(this.tokens)
  }

  get last(): AgentSession {
    const session = this.opened.at(-1)?.session
    if (!session) throw new Error('no session')
    return session
  }

  open: OpenTransport = (token, handlers) => {
    const session = new AgentSession(this, token, handlers)
    this.opened.push({ token, session })
    setTimeout(() => {
      if (this.failOpen) handlers.onClose(this.failOpenCode)
      else handlers.onOpen()
    }, 0)
    return {
      send: (bytes) => session.receive(bytes),
      close: () => {
        session.closed = true
      },
    }
  }
}

export async function newAgent(): Promise<{
  agent: FakeAgent
  phone: Identity
  agentIdentity: Identity
}> {
  const agentIdentity = await generateIdentity()
  const phone = await generateIdentity()
  return { agent: new FakeAgent(agentIdentity, phone.publicKey), phone, agentIdentity }
}
