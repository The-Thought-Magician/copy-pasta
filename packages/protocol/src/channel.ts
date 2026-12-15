import { ProtocolError } from './errors.ts'
import { decodeFrame, encodeDataFrame } from './frame.ts'
import { MAX_PLAINTEXT } from './limits.ts'

export type Channel = {
  seal(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>>
  open(frame: Uint8Array): Promise<Uint8Array<ArrayBuffer>>
}

function counterBytes(counter: bigint): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, counter)
  return out
}

function nonce(counter: bigint): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(12)
  out.set(counterBytes(counter), 4)
  return out
}

function serial(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return (task) => {
    const next = tail.then(task)
    tail = next.catch(() => undefined)
    return next
  }
}

export function createChannel(sendKey: CryptoKey, recvKey: CryptoKey): Channel {
  let closed = false
  let sent = 0n
  let received = 0n
  const queueSeal = serial()
  const queueOpen = serial()

  function guarded<T>(failure: string, task: () => Promise<T>): () => Promise<T> {
    return async () => {
      if (closed) throw new ProtocolError('channel closed')
      try {
        return await task()
      } catch {
        closed = true
        throw new ProtocolError(failure)
      }
    }
  }

  return {
    seal: (bytes) =>
      queueSeal(
        guarded('seal failed', async () => {
          if (bytes.length > MAX_PLAINTEXT) throw new ProtocolError('too large')
          const ct = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: nonce(sent), additionalData: counterBytes(sent) },
            sendKey,
            new Uint8Array(bytes),
          )
          const frame = encodeDataFrame(sent, new Uint8Array(ct))
          sent += 1n
          return frame
        }),
      ),
    open: (frame) =>
      queueOpen(
        guarded('open failed', async () => {
          const parsed = decodeFrame(frame)
          if (parsed.kind !== 1 || parsed.counter !== received) throw new ProtocolError('bad frame')
          const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: nonce(received), additionalData: counterBytes(received) },
            recvKey,
            parsed.ciphertext,
          )
          received += 1n
          return new Uint8Array(plain)
        }),
      ),
  }
}
