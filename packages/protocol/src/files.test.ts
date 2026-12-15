import { describe, expect, it } from 'vitest'
import { randomId, sha256, toBase64Url } from './bytes.ts'
import { ProtocolError } from './errors.ts'
import {
  type FileMessage,
  FileReceiver,
  FileSender,
  type FileSink,
  type FileSource,
} from './files.ts'
import { CHUNK_SIZE, MAX_FILE_SIZE, WINDOW } from './limits.ts'

const KB = 1024

function memorySink(initial = new Uint8Array(0)): FileSink & { data: Uint8Array } {
  const sink = {
    data: new Uint8Array(initial),
    async write(offset: number, data: Uint8Array) {
      if (sink.data.length < offset + data.length) {
        const grown = new Uint8Array(offset + data.length)
        grown.set(sink.data)
        sink.data = grown
      }
      sink.data.set(data, offset)
    },
    hash: () => sha256(sink.data),
  }
  return sink
}

async function source(content: Uint8Array, over: Partial<FileSource> = {}): Promise<FileSource> {
  return {
    id: randomId(),
    name: 'file.bin',
    size: content.length,
    sha256: await sha256(content),
    read: async (offset, length) => content.slice(offset, offset + length),
    ...over,
  }
}

type Run = {
  sender: FileSender
  receiver: FileReceiver
  sink: ReturnType<typeof memorySink>
  maxInFlight: number
  chunkOffsets: number[]
}

async function transfer(
  content: Uint8Array,
  options: { sink?: ReturnType<typeof memorySink>; held?: number; src?: Partial<FileSource> } = {},
): Promise<Run> {
  const src = await source(content, options.src)
  const sink = options.sink ?? memorySink()
  const sender = new FileSender(src)
  const resume =
    options.held === undefined
      ? undefined
      : { id: src.id, size: src.size, sha256: src.sha256, held: options.held }
  const receiver = new FileReceiver(sink, resume)
  const run: Run = { sender, receiver, sink, maxInFlight: 0, chunkOffsets: [] }
  let inFlight = 0
  const toReceiver: FileMessage[] = [sender.offer()]
  const toSender: FileMessage[] = []
  while (toReceiver.length > 0 || toSender.length > 0) {
    const forReceiver = toReceiver.shift()
    if (forReceiver) {
      if (forReceiver.t === 'file.chunk') {
        inFlight += 1
        run.maxInFlight = Math.max(run.maxInFlight, inFlight)
        run.chunkOffsets.push(forReceiver.offset)
      }
      toSender.push(...(await receiver.handle(forReceiver)))
      continue
    }
    const forSender = toSender.shift()
    if (forSender) {
      if (forSender.t === 'file.ack' && inFlight > 0) inFlight -= 1
      toReceiver.push(...(await sender.handle(forSender)))
    }
  }
  return run
}

function pattern(length: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(length).map((_, i) => (i * 31 + 7) % 251)
}

describe('transfers', () => {
  it('moves a zero-byte file with no chunks', async () => {
    const run = await transfer(new Uint8Array(0))
    expect(run.chunkOffsets).toEqual([])
    expect(run.sender.status).toBe('done')
    expect(run.receiver.status).toBe('done')
    expect(run.sink.data).toHaveLength(0)
  })

  it.each([
    ['one byte', 1],
    ['one byte under a chunk', CHUNK_SIZE - 1],
    ['exactly one chunk', CHUNK_SIZE],
    ['one byte over a chunk', CHUNK_SIZE + 1],
    ['exactly four chunks', 4 * CHUNK_SIZE],
    ['exactly five chunks', 5 * CHUNK_SIZE],
    ['five chunks and a bit', 5 * CHUNK_SIZE + 17],
    ['an uneven size', 3 * CHUNK_SIZE - 5 * KB],
  ])('moves %s intact', async (_name, size) => {
    const content = pattern(size)
    const run = await transfer(content)
    expect(run.sink.data).toEqual(content)
    expect(run.sender.status).toBe('done')
    expect(run.receiver.status).toBe('done')
    expect(run.sender.progress).toBe(size)
    expect(run.receiver.progress).toBe(size)
    const expected = Array.from({ length: Math.ceil(size / CHUNK_SIZE) }, (_, i) => i * CHUNK_SIZE)
    expect(run.chunkOffsets).toEqual(expected)
  })

  it('keeps at most 4 chunks unacknowledged and uses the whole window', async () => {
    const run = await transfer(pattern(10 * CHUNK_SIZE))
    expect(WINDOW).toBe(4)
    expect(run.maxInFlight).toBe(4)
  })

  it('sends the offer with the file id, name, size and hash', async () => {
    const content = pattern(100)
    const src = await source(content, { name: 'ré.txt' })
    expect(new FileSender(src).offer()).toEqual({
      t: 'file.offer',
      id: src.id,
      name: 'ré.txt',
      size: 100,
      sha256: toBase64Url(src.sha256),
    })
  })

  it('opens the window with four chunks, then one per acknowledgement', async () => {
    const content = pattern(6 * CHUNK_SIZE)
    const src = await source(content)
    const sender = new FileSender(src)
    sender.offer()
    const first = await sender.handle({ t: 'file.ack', id: src.id, offset: 0 })
    expect(first.map((m) => (m.t === 'file.chunk' ? m.offset : -1))).toEqual([
      0,
      CHUNK_SIZE,
      2 * CHUNK_SIZE,
      3 * CHUNK_SIZE,
    ])
    expect(sender.progress).toBe(0)
    const next = await sender.handle({ t: 'file.ack', id: src.id, offset: CHUNK_SIZE })
    expect(next.map((m) => (m.t === 'file.chunk' ? m.offset : -1))).toEqual([4 * CHUNK_SIZE])
    expect(sender.progress).toBe(CHUNK_SIZE)
    const more = await sender.handle({ t: 'file.ack', id: src.id, offset: 2 * CHUNK_SIZE })
    expect(more.map((m) => (m.t === 'file.chunk' ? m.offset : -1))).toEqual([5 * CHUNK_SIZE])
    expect(await sender.handle({ t: 'file.ack', id: src.id, offset: 3 * CHUNK_SIZE })).toEqual([])
  })

  it('accepts a 100 MiB offer', async () => {
    const src = await source(new Uint8Array(0), { size: MAX_FILE_SIZE })
    expect(new FileSender(src).offer().size).toBe(MAX_FILE_SIZE)
  })
})

describe('resume', () => {
  it('continues from the chunks a partial file already holds', async () => {
    const content = pattern(6 * CHUNK_SIZE + 99)
    const src = await source(content)
    const sink = memorySink()
    const first = new FileReceiver(sink)
    const sender1 = new FileSender(src)
    await first.handle(sender1.offer())
    const chunks = await sender1.handle({ t: 'file.ack', id: src.id, offset: 0 })
    for (const chunk of chunks.slice(0, 2)) await first.handle(chunk)
    expect(sink.data).toHaveLength(2 * CHUNK_SIZE)

    const receiver = new FileReceiver(sink, {
      id: src.id,
      size: src.size,
      sha256: src.sha256,
      held: 2 * CHUNK_SIZE,
    })
    const sender2 = new FileSender(src)
    const [ack] = await receiver.handle(sender2.offer())
    expect(ack).toEqual({ t: 'file.ack', id: src.id, offset: 2 * CHUNK_SIZE })
    expect(receiver.progress).toBe(2 * CHUNK_SIZE)
    const resumed = await sender2.handle(ack as FileMessage)
    expect(resumed.map((m) => (m.t === 'file.chunk' ? m.offset : -1))).toEqual([
      2 * CHUNK_SIZE,
      3 * CHUNK_SIZE,
      4 * CHUNK_SIZE,
      5 * CHUNK_SIZE,
    ])
    expect(sender2.progress).toBe(2 * CHUNK_SIZE)
  })

  it('finishes a whole transfer from a partial file', async () => {
    const content = pattern(5 * CHUNK_SIZE + 3)
    const sink = memorySink(content.slice(0, 2 * CHUNK_SIZE))
    const run = await transfer(content, { sink, held: 2 * CHUNK_SIZE })
    expect(run.sink.data).toEqual(content)
    expect(run.chunkOffsets).toEqual([
      2 * CHUNK_SIZE,
      3 * CHUNK_SIZE,
      4 * CHUNK_SIZE,
      5 * CHUNK_SIZE,
    ])
    expect(run.sender.status).toBe('done')
    expect(run.receiver.status).toBe('done')
  })

  it('continues from an offset that is not on a chunk boundary', async () => {
    const content = pattern(2 * CHUNK_SIZE)
    const held = CHUNK_SIZE + 100
    const sink = memorySink(content.slice(0, held))
    const run = await transfer(content, { sink, held })
    expect(run.sink.data).toEqual(content)
    expect(run.chunkOffsets).toEqual([held])
  })

  it('finishes at once when the file is already complete', async () => {
    const content = pattern(CHUNK_SIZE + 5)
    const run = await transfer(content, { sink: memorySink(content), held: content.length })
    expect(run.chunkOffsets).toEqual([])
    expect(run.sender.status).toBe('done')
    expect(run.receiver.status).toBe('done')
  })

  it('starts from zero when the resume state is for a different file or is impossible', async () => {
    const content = pattern(CHUNK_SIZE + 5)
    const src = await source(content)
    const other = await sha256(pattern(3))
    const cases = [
      { id: randomId(), size: src.size, sha256: src.sha256, held: CHUNK_SIZE },
      { id: src.id, size: src.size + 1, sha256: src.sha256, held: CHUNK_SIZE },
      { id: src.id, size: src.size, sha256: other, held: CHUNK_SIZE },
      { id: src.id, size: src.size, sha256: src.sha256, held: src.size + 1 },
      { id: src.id, size: src.size, sha256: src.sha256.slice(0, 31), held: CHUNK_SIZE },
    ]
    for (const resume of cases) {
      const receiver = new FileReceiver(memorySink(), resume)
      const [ack] = await receiver.handle(new FileSender(src).offer())
      expect(ack).toEqual({ t: 'file.ack', id: src.id, offset: 0 })
    }
  })
})

describe('wrong content', () => {
  it('rejects a file whose hash does not match and tells the sender', async () => {
    const content = pattern(2 * CHUNK_SIZE + 10)
    const run = await transfer(content, { src: { sha256: await sha256(pattern(5)) } })
    expect(run.receiver.status).toBe('failed')
    expect(run.receiver.reason).toBe('hash')
    expect(run.sender.status).toBe('cancelled')
    expect(run.sender.reason).toBe('hash')
  })

  it('sends file.done only after a matching hash', async () => {
    const content = pattern(CHUNK_SIZE)
    const src = await source(content)
    const receiver = new FileReceiver(memorySink())
    await receiver.handle(new FileSender(src).offer())
    const out = await receiver.handle({
      t: 'file.chunk',
      id: src.id,
      offset: 0,
      data: content,
    })
    expect(out).toEqual([
      { t: 'file.ack', id: src.id, offset: CHUNK_SIZE },
      { t: 'file.done', id: src.id },
    ])
  })

  it('answers a hash mismatch with file.ack then file.cancel hash', async () => {
    const content = pattern(10)
    const src = await source(content, { sha256: await sha256(pattern(11)) })
    const receiver = new FileReceiver(memorySink())
    await receiver.handle(new FileSender(src).offer())
    const out = await receiver.handle({ t: 'file.chunk', id: src.id, offset: 0, data: content })
    expect(out).toEqual([
      { t: 'file.ack', id: src.id, offset: 10 },
      { t: 'file.cancel', id: src.id, reason: 'hash' },
    ])
  })
})

describe('receiver protocol errors', () => {
  async function started(size = 3 * CHUNK_SIZE) {
    const content = pattern(size)
    const src = await source(content)
    const sink = memorySink()
    const receiver = new FileReceiver(sink)
    await receiver.handle(new FileSender(src).offer())
    return { content, src, sink, receiver }
  }

  it('cancels on a chunk that skips ahead, repeats or goes back', async () => {
    for (const offset of [CHUNK_SIZE, 1, 0]) {
      const { src, receiver, content } = await started()
      if (offset === 0) {
        await receiver.handle({
          t: 'file.chunk',
          id: src.id,
          offset: 0,
          data: content.slice(0, 10),
        })
      }
      const out = await receiver.handle({
        t: 'file.chunk',
        id: src.id,
        offset,
        data: content.slice(0, 10),
      })
      expect(out).toEqual([{ t: 'file.cancel', id: src.id, reason: 'protocol' }])
      expect(receiver.status).toBe('failed')
    }
  })

  it('cancels on an oversized, empty or overrunning chunk', async () => {
    const bad = [new Uint8Array(CHUNK_SIZE + 1), new Uint8Array(0)]
    for (const data of bad) {
      const { src, receiver, sink } = await started()
      const out = await receiver.handle({ t: 'file.chunk', id: src.id, offset: 0, data })
      expect(out).toEqual([{ t: 'file.cancel', id: src.id, reason: 'protocol' }])
      expect(sink.data).toHaveLength(0)
    }
    const { src, receiver } = await started(100)
    const out = await receiver.handle({
      t: 'file.chunk',
      id: src.id,
      offset: 0,
      data: new Uint8Array(101),
    })
    expect(out).toEqual([{ t: 'file.cancel', id: src.id, reason: 'protocol' }])
  })

  it('cancels on a second offer, an ack or a done', async () => {
    for (const make of [
      (id: string): FileMessage => ({
        t: 'file.offer',
        id,
        name: 'x',
        size: 1,
        sha256: toBase64Url(new Uint8Array(32)),
      }),
      (id: string): FileMessage => ({ t: 'file.ack', id, offset: 0 }),
      (id: string): FileMessage => ({ t: 'file.done', id }),
    ]) {
      const { src, receiver } = await started()
      expect(await receiver.handle(make(src.id))).toEqual([
        { t: 'file.cancel', id: src.id, reason: 'protocol' },
      ])
      expect(receiver.status).toBe('failed')
    }
  })

  it('ignores everything after a failure', async () => {
    const { src, receiver, content } = await started()
    await receiver.handle({ t: 'file.chunk', id: src.id, offset: 5, data: content.slice(0, 5) })
    expect(
      await receiver.handle({ t: 'file.chunk', id: src.id, offset: 0, data: content.slice(0, 5) }),
    ).toEqual([])
    expect(await receiver.handle({ t: 'file.cancel', id: src.id, reason: 'x' })).toEqual([])
    expect(receiver.reason).toBe('protocol')
  })

  it('throws ProtocolError for an unknown id or a chunk before any offer', async () => {
    const { receiver } = await started()
    const other = randomId()
    await expect(receiver.handle({ t: 'file.done', id: other })).rejects.toThrow(ProtocolError)
    await expect(receiver.handle({ t: 'file.cancel', id: other, reason: 'x' })).rejects.toThrow(
      ProtocolError,
    )
    await expect(
      receiver.handle({ t: 'file.chunk', id: other, offset: 0, data: new Uint8Array(1) }),
    ).rejects.toThrow(ProtocolError)
    const fresh = new FileReceiver(memorySink())
    await expect(
      fresh.handle({ t: 'file.chunk', id: other, offset: 0, data: new Uint8Array(1) }),
    ).rejects.toThrow(ProtocolError)
    await expect(fresh.handle({ t: 'file.cancel', id: other, reason: 'x' })).rejects.toThrow(
      ProtocolError,
    )
    expect(fresh.status).toBe('waiting')
  })

  it('cancels when the sink fails to write or to hash', async () => {
    const content = pattern(10)
    const src = await source(content)
    const chunk: FileMessage = { t: 'file.chunk', id: src.id, offset: 0, data: content }
    const brokenWrite = new FileReceiver({
      write: () => Promise.reject(new Error('disk full /secret/path')),
      hash: () => sha256(content),
    })
    await brokenWrite.handle(new FileSender(src).offer())
    expect(await brokenWrite.handle(chunk)).toEqual([
      { t: 'file.cancel', id: src.id, reason: 'io' },
    ])
    expect(brokenWrite.status).toBe('failed')
    const brokenHash = new FileReceiver({
      write: async () => undefined,
      hash: () => Promise.reject(new Error('gone')),
    })
    await brokenHash.handle(new FileSender(src).offer())
    expect(await brokenHash.handle(chunk)).toEqual([
      { t: 'file.ack', id: src.id, offset: 10 },
      { t: 'file.cancel', id: src.id, reason: 'io' },
    ])
  })
})

describe('sender protocol errors', () => {
  async function started(size = 6 * CHUNK_SIZE) {
    const content = pattern(size)
    const src = await source(content)
    const sender = new FileSender(src)
    sender.offer()
    return { content, src, sender }
  }
  const cancel = (id: string, reason = 'protocol'): FileMessage => ({
    t: 'file.cancel',
    id,
    reason,
  })

  it('cancels on an ack before the offer was sent', async () => {
    const src = await source(pattern(10))
    const sender = new FileSender(src)
    expect(await sender.handle({ t: 'file.ack', id: src.id, offset: 0 })).toEqual([cancel(src.id)])
    expect(sender.status).toBe('failed')
  })

  it('cancels on an ack beyond the file size', async () => {
    const { src, sender } = await started(10)
    expect(await sender.handle({ t: 'file.ack', id: src.id, offset: 11 })).toEqual([cancel(src.id)])
  })

  it('cancels on acks that are repeated, early, late or reordered', async () => {
    for (const offsets of [
      [0, 0],
      [0, 2 * CHUNK_SIZE],
      [0, 5 * CHUNK_SIZE],
      [0, CHUNK_SIZE, CHUNK_SIZE],
      [0, CHUNK_SIZE + 1],
      [0, 7],
    ]) {
      const { src, sender } = await started()
      let last: FileMessage[] = []
      for (const offset of offsets)
        last = await sender.handle({ t: 'file.ack', id: src.id, offset })
      expect(last).toEqual([cancel(src.id)])
      expect(sender.status).toBe('failed')
    }
  })

  it('cancels on file.done before everything is acknowledged, and on offers and chunks', async () => {
    for (const make of [
      (id: string): FileMessage => ({ t: 'file.done', id }),
      (id: string): FileMessage => ({
        t: 'file.offer',
        id,
        name: 'x',
        size: 1,
        sha256: toBase64Url(new Uint8Array(32)),
      }),
      (id: string): FileMessage => ({ t: 'file.chunk', id, offset: 0, data: new Uint8Array(1) }),
    ]) {
      const { src, sender } = await started()
      await sender.handle({ t: 'file.ack', id: src.id, offset: 0 })
      expect(await sender.handle(make(src.id))).toEqual([cancel(src.id)])
    }
    const { src, sender } = await started()
    expect(await sender.handle({ t: 'file.done', id: src.id })).toEqual([cancel(src.id)])
  })

  it('throws ProtocolError for an unknown id', async () => {
    const { sender } = await started()
    await expect(sender.handle({ t: 'file.ack', id: randomId(), offset: 0 })).rejects.toThrow(
      ProtocolError,
    )
    await expect(sender.handle({ t: 'file.cancel', id: randomId(), reason: 'x' })).rejects.toThrow(
      ProtocolError,
    )
  })

  it('cancels when the file cannot be read or is shorter than promised', async () => {
    for (const read of [
      () => Promise.reject(new Error('EIO')),
      async (_offset: number, length: number) => new Uint8Array(length - 1),
    ]) {
      const src = await source(pattern(CHUNK_SIZE * 2), { read })
      const sender = new FileSender(src)
      sender.offer()
      expect(await sender.handle({ t: 'file.ack', id: src.id, offset: 0 })).toEqual([
        { t: 'file.cancel', id: src.id, reason: 'io' },
      ])
      expect(sender.status).toBe('failed')
    }
  })

  it('keeps the chunks it read before a later read failed', async () => {
    let calls = 0
    const content = pattern(3 * CHUNK_SIZE)
    const src = await source(content, {
      read: async (offset, length) => {
        calls += 1
        if (calls === 3) throw new Error('EIO')
        return content.slice(offset, offset + length)
      },
    })
    const sender = new FileSender(src)
    sender.offer()
    const out = await sender.handle({ t: 'file.ack', id: src.id, offset: 0 })
    expect(out.map((m) => m.t)).toEqual(['file.chunk', 'file.chunk', 'file.cancel'])
  })

  it('offers only once', async () => {
    const { sender } = await started()
    expect(() => sender.offer()).toThrow(ProtocolError)
  })

  it('refuses to be built from an invalid source', async () => {
    const good = await source(pattern(5))
    const bad: Partial<FileSource>[] = [
      { id: 'short' },
      { name: '' },
      { name: 'a'.repeat(256) },
      { size: -1 },
      { size: MAX_FILE_SIZE + 1 },
      { size: 1.5 },
      { sha256: new Uint8Array(31) },
    ]
    for (const over of bad) {
      expect(() => new FileSender({ ...good, ...over })).toThrow(ProtocolError)
    }
  })
})

describe('cancel', () => {
  it('lets the sender cancel and the receiver stop', async () => {
    const content = pattern(3 * CHUNK_SIZE)
    const src = await source(content)
    const sender = new FileSender(src)
    const receiver = new FileReceiver(memorySink())
    await receiver.handle(sender.offer())
    const out = sender.cancel('user')
    expect(out).toEqual([{ t: 'file.cancel', id: src.id, reason: 'user' }])
    expect(sender.status).toBe('cancelled')
    expect(sender.reason).toBe('user')
    expect(await receiver.handle(out[0] as FileMessage)).toEqual([])
    expect(receiver.status).toBe('cancelled')
    expect(receiver.reason).toBe('user')
    expect(sender.cancel('again')).toEqual([])
    expect(await sender.handle({ t: 'file.ack', id: src.id, offset: 0 })).toEqual([])
  })

  it('lets the receiver cancel and the sender stop', async () => {
    const content = pattern(3 * CHUNK_SIZE)
    const src = await source(content)
    const sender = new FileSender(src)
    const receiver = new FileReceiver(memorySink())
    await receiver.handle(sender.offer())
    const out = receiver.cancel('no space')
    expect(out).toEqual([{ t: 'file.cancel', id: src.id, reason: 'no space' }])
    expect(receiver.status).toBe('cancelled')
    expect(await sender.handle(out[0] as FileMessage)).toEqual([])
    expect(sender.status).toBe('cancelled')
    expect(receiver.cancel('again')).toEqual([])
    expect(
      await receiver.handle({ t: 'file.chunk', id: src.id, offset: 0, data: content.slice(0, 5) }),
    ).toEqual([])
  })

  it('has nothing to send when cancelled before an offer', async () => {
    const receiver = new FileReceiver(memorySink())
    expect(receiver.cancel('x')).toEqual([])
    expect(receiver.status).toBe('waiting')
    const sender = new FileSender(await source(pattern(5)))
    expect(sender.cancel('x')).toEqual([])
    expect(sender.status).toBe('cancelled')
    expect(() => sender.offer()).toThrow(ProtocolError)
  })

  it('does nothing after a transfer is done', async () => {
    const run = await transfer(pattern(10))
    expect(run.sender.cancel('late')).toEqual([])
    expect(run.receiver.cancel('late')).toEqual([])
    expect(run.sender.status).toBe('done')
  })
})

describe('concurrent calls', () => {
  it('handles chunks and acknowledgements one after another in call order', async () => {
    const content = pattern(4 * CHUNK_SIZE)
    const src = await source(content)
    const sender = new FileSender(src)
    const receiver = new FileReceiver(memorySink())
    await receiver.handle(sender.offer())
    const chunks = await sender.handle({ t: 'file.ack', id: src.id, offset: 0 })
    const acks = (await Promise.all(chunks.map((c) => receiver.handle(c)))).flat()
    expect(acks.map((m) => (m.t === 'file.ack' ? m.offset : -1)).slice(0, 4)).toEqual([
      CHUNK_SIZE,
      2 * CHUNK_SIZE,
      3 * CHUNK_SIZE,
      4 * CHUNK_SIZE,
    ])
    const replies = await Promise.all(acks.map((m) => sender.handle(m)))
    expect(replies.flat()).toEqual([])
    expect(sender.status).toBe('done')
    expect(receiver.status).toBe('done')
  })

  it('does not let a failure in one call stop later calls from being answered', async () => {
    const { src, sender } = await (async () => {
      const content = pattern(2 * CHUNK_SIZE)
      const s = await source(content)
      const f = new FileSender(s)
      f.offer()
      return { src: s, sender: f }
    })()
    const results = await Promise.allSettled([
      sender.handle({ t: 'file.ack', id: randomId(), offset: 0 }),
      sender.handle({ t: 'file.ack', id: src.id, offset: 0 }),
    ])
    expect(results[0]?.status).toBe('rejected')
    expect(results[1]?.status).toBe('fulfilled')
  })
})
