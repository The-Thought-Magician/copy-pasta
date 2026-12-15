import {
  type AgentMessage,
  type FileChunk,
  type FileMessage,
  FileReceiver,
  FileSender,
  type PhoneMessage,
  randomId,
  sha256,
} from '@copy-pasta/protocol'

export type Sent = PhoneMessage | FileChunk

export function isFileMessage(message: Sent | AgentMessage): message is FileMessage {
  return message.t.startsWith('file.')
}

export class AgentFiles {
  stored = new Map<string, { data: Uint8Array; held: number }>()
  receivers = new Map<string, FileReceiver>()
  senders = new Map<string, FileSender>()
  deliver: (message: FileMessage) => void
  chain: Promise<void> = Promise.resolve()
  dropChunksAfter = Number.POSITIVE_INFINITY
  stallAfter = Number.POSITIVE_INFINITY
  acks = 0
  chunks = 0

  constructor(deliver: (message: FileMessage) => void) {
    this.deliver = deliver
  }

  fromPhone(message: Sent): void {
    this.chain = this.chain.then(async () => {
      if (!isFileMessage(message)) return
      const sender = this.senders.get(message.id)
      if (sender && message.t !== 'file.chunk' && message.t !== 'file.offer') {
        if (message.t === 'file.ack' && ++this.acks > this.stallAfter) return
        for (const out of await sender.handle(message)) this.deliver(out)
        return
      }
      if (message.t === 'file.chunk' && ++this.chunks > this.dropChunksAfter) return
      let receiver = this.receivers.get(message.id)
      if (message.t === 'file.offer') {
        const held = this.stored.get(message.id)
        const sink = {
          write: async (offset: number, data: Uint8Array) => {
            const entry = this.stored.get(message.id) ?? {
              data: new Uint8Array(message.size),
              held: 0,
            }
            entry.data.set(data, offset)
            entry.held = offset + data.length
            this.stored.set(message.id, entry)
          },
          hash: async () => sha256(this.stored.get(message.id)?.data ?? new Uint8Array()),
        }
        receiver = new FileReceiver(
          sink,
          held && {
            id: message.id,
            size: message.size,
            sha256: Uint8Array.from(Buffer.from(message.sha256, 'base64url')),
            held: held.held,
          },
        )
        this.receivers.set(message.id, receiver)
      }
      if (!receiver) return
      for (const out of await receiver.handle(message)) this.deliver(out)
    })
  }

  async offer(content: Uint8Array, name: string, claimedHash?: Uint8Array): Promise<string> {
    const id = randomId()
    const sender = new FileSender({
      id,
      name,
      size: content.length,
      sha256: claimedHash ?? (await sha256(content)),
      read: async (offset, length) => content.slice(offset, offset + length),
    })
    this.senders.set(id, sender)
    this.deliver(sender.offer())
    return id
  }

  idle(): Promise<void> {
    return this.chain
  }
}

export function fileOf(size: number, name = 'a.bin'): { file: File; bytes: Uint8Array } {
  const bytes = new Uint8Array(size).map((_, i) => (i * 7) % 251)
  return { file: new File([bytes], name), bytes }
}

export async function blobBytes(blob: Blob | undefined): Promise<Uint8Array> {
  if (!blob) throw new Error('no blob')
  return new Uint8Array(await blob.arrayBuffer())
}
