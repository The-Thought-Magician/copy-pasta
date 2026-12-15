import {
  type AgentMessage,
  type FileChunk,
  type FileMessage,
  type FileOffer,
  FileReceiver,
  FileSender,
  fromBase64Url,
  MAX_FILE_SIZE,
  type PhoneMessage,
  randomId,
  sha256,
} from '@copy-pasta/protocol'

export type TransferStatus = 'offered' | 'active' | 'paused' | 'done' | 'cancelled' | 'failed'

export type TransferView = {
  id: string
  name: string
  size: number
  direction: 'send' | 'receive'
  status: TransferStatus
  progress: number
  reason: string | undefined
  blob: Blob | undefined
}

export type Transfers = {
  subscribe(listener: () => void): () => void
  getSnapshot(): TransferView[]
  sendFile(file: File): Promise<void>
  accept(id: string): void
  decline(id: string): void
  cancel(id: string): void
  handle(message: AgentMessage | FileChunk): void
  pause(): void
  resume(): void
}

export class TooLargeError extends Error {
  constructor() {
    super('The file is larger than 100 MB.')
  }
}

type Sink = ReturnType<typeof memorySink>

type Entry = {
  view: TransferView
  file: File | undefined
  sha: Uint8Array | undefined
  sender: FileSender | undefined
  offer: FileOffer | undefined
  receiver: FileReceiver | undefined
  sink: Sink | undefined
}

const FINISHED: TransferStatus[] = ['done', 'cancelled', 'failed']

function memorySink() {
  const chunks: Uint8Array<ArrayBuffer>[] = []
  return {
    chunks,
    async write(_offset: number, data: Uint8Array) {
      chunks.push(new Uint8Array(data))
    },
    hash: () => sha256(...chunks),
  }
}

export function createTransfers(deps: {
  send(message: PhoneMessage | FileChunk): boolean
}): Transfers {
  const entries = new Map<string, Entry>()
  const listeners = new Set<() => void>()
  let snapshot: TransferView[] = []

  function emit(): void {
    snapshot = [...entries.values()].map((entry) => entry.view)
    for (const listener of listeners) listener()
  }

  function change(entry: Entry, view: Partial<TransferView>): void {
    entry.view = { ...entry.view, ...view }
    emit()
  }

  function sendAll(messages: FileMessage[]): void {
    for (const message of messages) deps.send(message)
  }

  function start(entry: Entry, file: File, sha: Uint8Array): void {
    const sender = new FileSender({
      id: entry.view.id,
      name: entry.view.name,
      size: entry.view.size,
      sha256: sha,
      read: async (offset, length) =>
        new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
    })
    entry.sender = sender
    change(entry, { status: deps.send(sender.offer()) ? 'active' : 'paused' })
  }

  async function drive(entry: Entry, message: FileMessage): Promise<void> {
    const worker = entry.sender ?? entry.receiver
    const out = await worker?.handle(message)
    if (entry.view.status !== 'active' || !worker || !out) return
    sendAll(out)
    const finished = worker.status === 'done'
    change(entry, {
      progress: worker.progress,
      status: finished
        ? 'done'
        : worker.status === 'cancelled' || worker.status === 'failed'
          ? worker.status
          : 'active',
      reason: worker.reason,
      blob: finished && entry.sink ? new Blob(entry.sink.chunks) : undefined,
    })
  }

  function offered(offer: FileOffer): void {
    const entry: Entry = {
      view: {
        id: offer.id,
        name: offer.name,
        size: offer.size,
        direction: 'receive',
        status: 'offered',
        progress: 0,
        reason: undefined,
        blob: undefined,
      },
      file: undefined,
      sha: undefined,
      sender: undefined,
      offer,
      receiver: undefined,
      sink: undefined,
    }
    entries.set(offer.id, entry)
    emit()
  }

  function resumeDownload(entry: Entry, sink: Sink, offer: FileOffer): void {
    entry.receiver = new FileReceiver(sink, {
      id: offer.id,
      size: offer.size,
      sha256: fromBase64Url(offer.sha256),
      held: entry.view.progress,
    })
    change(entry, { status: 'active' })
    void drive(entry, offer)
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => snapshot,
    async sendFile(file) {
      if (file.size > MAX_FILE_SIZE) throw new TooLargeError()
      const sha = await sha256(new Uint8Array(await file.arrayBuffer()))
      const id = randomId()
      const entry: Entry = {
        view: {
          id,
          name: file.name.slice(0, 255) || 'file',
          size: file.size,
          direction: 'send',
          status: 'paused',
          progress: 0,
          reason: undefined,
          blob: undefined,
        },
        file,
        sha,
        sender: undefined,
        offer: undefined,
        receiver: undefined,
        sink: undefined,
      }
      entries.set(id, entry)
      start(entry, file, sha)
    },
    accept(id) {
      const entry = entries.get(id)
      if (!entry?.offer || entry.view.status !== 'offered') return
      entry.sink = memorySink()
      entry.receiver = new FileReceiver(entry.sink)
      change(entry, { status: 'active' })
      void drive(entry, entry.offer)
    },
    decline(id) {
      const entry = entries.get(id)
      if (entry?.view.status !== 'offered') return
      deps.send({ t: 'file.cancel', id, reason: 'declined' })
      change(entry, { status: 'cancelled' })
    },
    cancel(id) {
      const entry = entries.get(id)
      if (!entry || FINISHED.includes(entry.view.status)) return
      if (entry.view.status === 'offered') {
        this.decline(id)
        return
      }
      deps.send({ t: 'file.cancel', id, reason: 'cancelled' })
      change(entry, { status: 'cancelled' })
    },
    handle(message) {
      if (message.t === 'file.offer') {
        const existing = entries.get(message.id)
        if (!existing) offered(message)
        else if (existing.view.status === 'paused' && existing.sink) {
          resumeDownload(existing, existing.sink, message)
        }
        return
      }
      if (
        message.t !== 'file.ack' &&
        message.t !== 'file.done' &&
        message.t !== 'file.cancel' &&
        message.t !== 'file.chunk'
      ) {
        return
      }
      const entry = entries.get(message.id)
      const sending = entry?.view.direction === 'send'
      if (!entry) return
      if (entry.view.status === 'offered' && message.t === 'file.cancel') {
        change(entry, { status: 'cancelled', reason: message.reason })
      } else if (!(sending && message.t === 'file.chunk')) {
        void drive(entry, message)
      }
    },
    pause() {
      for (const entry of entries.values()) {
        if (entry.view.status === 'active') change(entry, { status: 'paused' })
      }
    },
    resume() {
      for (const entry of entries.values()) {
        if (
          entry.view.direction === 'send' &&
          entry.view.status === 'paused' &&
          entry.file &&
          entry.sha
        ) {
          start(entry, entry.file, entry.sha)
        }
      }
    },
  }
}
