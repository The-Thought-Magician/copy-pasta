import { bytesEqual, fromBase64Url, toBase64Url } from './bytes.ts'
import { ProtocolError } from './errors.ts'
import { CHUNK_SIZE, WINDOW } from './limits.ts'
import { type FileChunk, PhoneMessage } from './messages.ts'
import { serial } from './queue.ts'
import { parseOrThrow } from './schemas.ts'

export type FileOffer = Extract<PhoneMessage, { t: 'file.offer' }>
export type FileAck = Extract<PhoneMessage, { t: 'file.ack' }>
export type FileDone = Extract<PhoneMessage, { t: 'file.done' }>
export type FileCancel = Extract<PhoneMessage, { t: 'file.cancel' }>
export type FileMessage = FileOffer | FileAck | FileDone | FileCancel | FileChunk

export type FileSource = {
  id: string
  name: string
  size: number
  sha256: Uint8Array
  read(offset: number, length: number): Promise<Uint8Array>
}

export type FileSink = {
  write(offset: number, data: Uint8Array): Promise<void>
  hash(): Promise<Uint8Array>
}

export type ResumeState = { id: string; size: number; sha256: Uint8Array; held: number }
export type SenderStatus = 'new' | 'offered' | 'sending' | 'done' | 'cancelled' | 'failed'
export type ReceiverStatus = 'waiting' | 'receiving' | 'done' | 'cancelled' | 'failed'

const FINISHED: readonly string[] = ['done', 'cancelled', 'failed']

export class FileSender {
  #source: FileSource
  #offer: FileOffer
  #queue = serial()
  #state: SenderStatus = 'new'
  #reason: string | undefined
  #acked = 0
  #next = 0
  #inflight: number[] = []

  constructor(source: FileSource) {
    this.#source = source
    const offer = parseOrThrow(PhoneMessage, {
      t: 'file.offer',
      id: source.id,
      name: source.name,
      size: source.size,
      sha256: toBase64Url(source.sha256),
    })
    this.#offer = offer as FileOffer
  }

  get status(): SenderStatus {
    return this.#state
  }

  get reason(): string | undefined {
    return this.#reason
  }

  get progress(): number {
    return this.#acked
  }

  offer(): FileOffer {
    if (this.#state !== 'new') throw new ProtocolError('offer already made')
    this.#state = 'offered'
    return this.#offer
  }

  cancel(reason: string): FileCancel[] {
    if (FINISHED.includes(this.#state)) return []
    const sent = this.#state !== 'new'
    this.#state = 'cancelled'
    this.#reason = reason
    return sent ? [{ t: 'file.cancel', id: this.#source.id, reason }] : []
  }

  handle(message: FileMessage): Promise<FileMessage[]> {
    return this.#queue(() => this.#handle(message))
  }

  #fail(reason: string): FileCancel[] {
    this.#state = 'failed'
    this.#reason = reason
    return [{ t: 'file.cancel', id: this.#source.id, reason }]
  }

  async #handle(message: FileMessage): Promise<FileMessage[]> {
    if (FINISHED.includes(this.#state)) return []
    if (message.id !== this.#source.id) throw new ProtocolError('unknown file id')
    if (message.t === 'file.cancel') {
      this.#state = 'cancelled'
      this.#reason = message.reason
      return []
    }
    if (message.t === 'file.ack') return this.#ack(message.offset)
    if (
      message.t === 'file.done' &&
      this.#state === 'sending' &&
      this.#acked === this.#source.size
    ) {
      this.#state = 'done'
      return []
    }
    return this.#fail('protocol')
  }

  async #ack(offset: number): Promise<FileMessage[]> {
    if (this.#state === 'offered' && offset <= this.#source.size) {
      this.#acked = offset
      this.#next = offset
      this.#state = 'sending'
    } else if (this.#state === 'sending' && offset === this.#inflight[0]) {
      this.#inflight.shift()
      this.#acked = offset
    } else {
      return this.#fail('protocol')
    }
    const out: FileMessage[] = []
    while (this.#inflight.length < WINDOW && this.#next < this.#source.size) {
      const length = Math.min(CHUNK_SIZE, this.#source.size - this.#next)
      const data = await this.#source.read(this.#next, length).catch(() => new Uint8Array(0))
      if (data.length !== length) return [...out, ...this.#fail('io')]
      out.push({
        t: 'file.chunk',
        id: this.#source.id,
        offset: this.#next,
        data: new Uint8Array(data),
      })
      this.#next += length
      this.#inflight.push(this.#next)
    }
    return out
  }
}

export class FileReceiver {
  #sink: FileSink
  #resume: ResumeState | undefined
  #queue = serial()
  #state: ReceiverStatus = 'waiting'
  #reason: string | undefined
  #id = ''
  #size = 0
  #sha = new Uint8Array(0)
  #held = 0

  constructor(sink: FileSink, resume?: ResumeState) {
    this.#sink = sink
    this.#resume = resume
  }

  get status(): ReceiverStatus {
    return this.#state
  }

  get reason(): string | undefined {
    return this.#reason
  }

  get progress(): number {
    return this.#held
  }

  cancel(reason: string): FileCancel[] {
    if (FINISHED.includes(this.#state) || this.#state === 'waiting') return []
    this.#state = 'cancelled'
    this.#reason = reason
    return [{ t: 'file.cancel', id: this.#id, reason }]
  }

  handle(message: FileMessage): Promise<FileMessage[]> {
    return this.#queue(() => this.#handle(message))
  }

  #fail(reason: string): FileCancel[] {
    this.#state = 'failed'
    this.#reason = reason
    return [{ t: 'file.cancel', id: this.#id, reason }]
  }

  async #handle(message: FileMessage): Promise<FileMessage[]> {
    if (FINISHED.includes(this.#state)) return []
    if (this.#state === 'waiting') {
      if (message.t !== 'file.offer') throw new ProtocolError('unknown file id')
      return this.#start(message)
    }
    if (message.id !== this.#id) throw new ProtocolError('unknown file id')
    if (message.t === 'file.cancel') {
      this.#state = 'cancelled'
      this.#reason = message.reason
      return []
    }
    if (message.t === 'file.chunk') return this.#chunk(message)
    return this.#fail('protocol')
  }

  async #start(offer: FileOffer): Promise<FileMessage[]> {
    const sha = fromBase64Url(offer.sha256)
    const resume = this.#resume
    this.#held =
      resume &&
      resume.id === offer.id &&
      resume.size === offer.size &&
      bytesEqual(resume.sha256, sha) &&
      resume.held <= resume.size
        ? resume.held
        : 0
    this.#state = 'receiving'
    this.#id = offer.id
    this.#size = offer.size
    this.#sha = sha
    return this.#acknowledge()
  }

  async #chunk(chunk: FileChunk): Promise<FileMessage[]> {
    const end = chunk.offset + chunk.data.length
    if (
      chunk.offset !== this.#held ||
      chunk.data.length < 1 ||
      chunk.data.length > CHUNK_SIZE ||
      end > this.#size
    ) {
      return this.#fail('protocol')
    }
    try {
      await this.#sink.write(chunk.offset, chunk.data)
    } catch {
      return this.#fail('io')
    }
    this.#held = end
    return this.#acknowledge()
  }

  async #acknowledge(): Promise<FileMessage[]> {
    const ack: FileAck = { t: 'file.ack', id: this.#id, offset: this.#held }
    if (this.#held < this.#size) return [ack]
    const digest = await this.#sink.hash().catch(() => undefined)
    if (digest === undefined) return [ack, ...this.#fail('io')]
    if (!bytesEqual(digest, this.#sha)) return [ack, ...this.#fail('hash')]
    this.#state = 'done'
    return [ack, { t: 'file.done', id: this.#id }]
  }
}
