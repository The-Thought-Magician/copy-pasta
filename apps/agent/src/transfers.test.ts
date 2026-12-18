import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type AgentMessage,
  CHUNK_SIZE,
  type FileChunk,
  type FileOffer,
  randomId,
  sha256,
  toBase64Url,
} from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { FakeTimers } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { createInbox, type Inbox } from './inbox.ts'
import { makeLogger } from './log.ts'
import { openSource } from './outbox.ts'
import { createTransfers } from './transfers.ts'

type Sent = AgentMessage | FileChunk

async function setup(options: { inbox?: Inbox } = {}) {
  const dir = await scratchDir()
  const lines: string[] = []
  const log = makeLogger((line) => lines.push(line))
  const inbox =
    options.inbox ?? createInbox({ downloads: async () => dir, timers: new FakeTimers(), log })
  const sent: Sent[] = []
  const audited: string[] = []
  const transfers = createTransfers({
    inbox,
    openSource,
    post: async (message) => {
      sent.push(message)
    },
    log,
    audit: (action, detail) => audited.push(`${action} ${detail}`),
  })
  return { dir, lines, inbox, sent, transfers, audited }
}

async function offerOf(name: string, content: Uint8Array, id = randomId()): Promise<FileOffer> {
  return {
    t: 'file.offer',
    id,
    name,
    size: content.length,
    sha256: toBase64Url(await sha256(content)),
  }
}

const bytes = (text: string) => new TextEncoder().encode(text)
const kinds = (sent: Sent[]) =>
  sent.map((m) => (m.t === 'file.cancel' ? `cancel:${m.reason}` : m.t))

describe('incoming files', () => {
  it('acknowledges the offer and every chunk, then finishes the file', async () => {
    const { dir, sent, transfers, audited } = await setup()
    const content = bytes('hello world')
    const offer = await offerOf('hello.txt', content)
    await transfers.handle(offer)
    await transfers.handle({
      t: 'file.chunk',
      id: offer.id,
      offset: 0,
      data: content.subarray(0, 5),
    })
    await transfers.handle({ t: 'file.chunk', id: offer.id, offset: 5, data: content.subarray(5) })
    expect(sent).toEqual([
      { t: 'file.ack', id: offer.id, offset: 0 },
      { t: 'file.ack', id: offer.id, offset: 5 },
      { t: 'file.ack', id: offer.id, offset: 11 },
      { t: 'file.done', id: offer.id },
    ])
    expect(await readFile(join(dir, 'hello.txt'), 'utf8')).toBe('hello world')
    expect(await readdir(dir)).toEqual(['hello.txt'])
    expect(transfers.active()).toBe(0)
    expect(audited).toEqual(['file.received 11 B'])
  })

  it('deletes the part file and cancels when the hash does not match', async () => {
    const { dir, sent, transfers } = await setup()
    const offer = await offerOf('bad.bin', bytes('right'))
    await transfers.handle(offer)
    await transfers.handle({ t: 'file.chunk', id: offer.id, offset: 0, data: bytes('wrong') })
    expect(kinds(sent)).toEqual(['file.ack', 'file.ack', 'cancel:hash'])
    expect(await readdir(dir)).toEqual([])
    expect(transfers.active()).toBe(0)
  })

  it('refuses a fourth file at once and a repeated id', async () => {
    const { sent, transfers } = await setup()
    const offers = await Promise.all(
      ['a', 'b', 'c', 'd'].map((n) => offerOf(n, bytes(n.repeat(10)))),
    )
    for (const offer of offers) await transfers.handle(offer)
    expect(kinds(sent)).toEqual(['file.ack', 'file.ack', 'file.ack', 'cancel:busy'])
    sent.length = 0
    const first = offers[0]
    if (first) await transfers.handle(first)
    expect(kinds(sent)).toEqual(['cancel:busy'])
    expect(transfers.active()).toBe(3)
  })

  it('takes a new file once one has finished', async () => {
    const { transfers } = await setup()
    for (let i = 0; i < 5; i++) {
      const content = bytes(`file ${i}`)
      const offer = await offerOf('same.txt', content)
      await transfers.handle(offer)
      await transfers.handle({ t: 'file.chunk', id: offer.id, offset: 0, data: content })
    }
    expect(transfers.active()).toBe(0)
  })

  it('discards the part file when the phone cancels', async () => {
    const { dir, sent, transfers } = await setup()
    const content = bytes('abcdefgh')
    const offer = await offerOf('c.bin', content)
    await transfers.handle(offer)
    await transfers.handle({
      t: 'file.chunk',
      id: offer.id,
      offset: 0,
      data: content.subarray(0, 4),
    })
    await transfers.handle({ t: 'file.cancel', id: offer.id, reason: 'user' })
    expect(await readdir(dir)).toEqual([])
    expect(transfers.active()).toBe(0)
    expect(kinds(sent)).toEqual(['file.ack', 'file.ack'])
  })

  it('keeps the part file when the session ends, and resumes it later', async () => {
    const { dir, inbox, transfers } = await setup()
    const content = bytes('0123456789')
    const offer = await offerOf('r.bin', content)
    await transfers.handle(offer)
    await transfers.handle({
      t: 'file.chunk',
      id: offer.id,
      offset: 0,
      data: content.subarray(0, 6),
    })
    await transfers.end()
    expect(await readdir(dir)).toHaveLength(1)
    expect(transfers.active()).toBe(0)

    const next = await setup({ inbox })
    await next.transfers.handle(offer)
    expect(next.sent).toEqual([{ t: 'file.ack', id: offer.id, offset: 6 }])
    await next.transfers.handle({
      t: 'file.chunk',
      id: offer.id,
      offset: 6,
      data: content.subarray(6),
    })
    expect(await readFile(join(dir, 'r.bin'), 'utf8')).toBe('0123456789')
  })

  it('answers a chunk for an unknown file with a cancel', async () => {
    const { sent, transfers } = await setup()
    const id = randomId()
    await transfers.handle({ t: 'file.chunk', id, offset: 0, data: bytes('x') })
    expect(sent).toEqual([{ t: 'file.cancel', id, reason: 'unknown' }])
  })

  it('ignores an ack, done or cancel for an unknown file', async () => {
    const { sent, transfers } = await setup()
    const id = randomId()
    await transfers.handle({ t: 'file.ack', id, offset: 0 })
    await transfers.handle({ t: 'file.done', id })
    await transfers.handle({ t: 'file.cancel', id, reason: 'x' })
    expect(sent).toEqual([])
  })

  it('cancels with io when the downloads folder cannot be used, and logs the code', async () => {
    const { lines, sent, transfers } = await setup({
      inbox: {
        open: async () => {
          throw Object.assign(new Error('downloads folder lookup failed'), { code: 'ENOENT' })
        },
        sweep: async () => 0,
        start: () => () => undefined,
      },
    })
    const offer = await offerOf('x.txt', bytes('x'))
    await transfers.handle(offer)
    expect(sent).toEqual([{ t: 'file.cancel', id: offer.id, reason: 'io' }])
    expect(lines).toEqual(['file.open_failed code=ENOENT'])
  })

  it('cancels with io when the finished file cannot be put in place', async () => {
    const { dir, inbox } = await setup()
    const failing: Inbox = {
      ...inbox,
      open: async (offer) => {
        const incoming = await inbox.open(offer)
        return {
          ...incoming,
          finish: async () => {
            throw new Error('no free name')
          },
        }
      },
    }
    const { sent, transfers, lines, audited } = await setup({ inbox: failing })
    const content = bytes('abc')
    const offer = await offerOf('f.txt', content)
    await transfers.handle(offer)
    await transfers.handle({ t: 'file.chunk', id: offer.id, offset: 0, data: content })
    expect(kinds(sent)).toEqual(['file.ack', 'file.ack', 'cancel:io'])
    expect(lines).toEqual(['file.finish_failed code=Error'])
    expect(audited).toEqual([])
    expect(await readdir(dir)).toEqual([])
    expect(transfers.active()).toBe(0)
  })

  it('accepts an empty file', async () => {
    const { dir, sent, transfers } = await setup()
    const offer = await offerOf('empty.txt', new Uint8Array(0))
    await transfers.handle(offer)
    expect(kinds(sent)).toEqual(['file.ack', 'file.done'])
    expect(await readFile(join(dir, 'empty.txt'), 'utf8')).toBe('')
  })

  it('cancels when the phone breaks the protocol', async () => {
    const { sent, transfers } = await setup()
    const offer = await offerOf('p.bin', bytes('abcdefgh'))
    await transfers.handle(offer)
    await transfers.handle({ t: 'file.chunk', id: offer.id, offset: 4, data: bytes('efgh') })
    expect(kinds(sent)).toEqual(['file.ack', 'cancel:protocol'])
    expect(transfers.active()).toBe(0)
  })
})

describe('outgoing files', () => {
  async function fileOf(size: number): Promise<{ path: string; content: Uint8Array }> {
    const dir = await scratchDir()
    const content = new Uint8Array(size).map((_, i) => i % 251)
    const path = join(dir, 'out.bin')
    await writeFile(path, content)
    return { path, content }
  }

  it('offers the file, sends chunks as they are acknowledged, and reports success', async () => {
    const { sent, transfers, audited } = await setup()
    const { path, content } = await fileOf(CHUNK_SIZE * 2 + 10)
    const job = await transfers.send(path)
    const offer = sent[0]
    expect(offer).toMatchObject({ t: 'file.offer', name: 'out.bin', size: content.length })
    if (offer?.t !== 'file.offer') throw new Error('no offer')
    expect(job.name).toBe('out.bin')
    expect(transfers.active()).toBe(1)

    await transfers.handle({ t: 'file.ack', id: offer.id, offset: 0 })
    const chunks = sent.filter((m): m is FileChunk => m.t === 'file.chunk')
    expect(chunks.map((c) => [c.offset, c.data.length])).toEqual([
      [0, CHUNK_SIZE],
      [CHUNK_SIZE, CHUNK_SIZE],
      [CHUNK_SIZE * 2, 10],
    ])
    for (const chunk of chunks) {
      await transfers.handle({
        t: 'file.ack',
        id: offer.id,
        offset: chunk.offset + chunk.data.length,
      })
    }
    await transfers.handle({ t: 'file.done', id: offer.id })
    expect(await job.done).toEqual({ ok: true })
    expect(transfers.active()).toBe(0)
    expect(audited).toEqual(['file.sent 512.0 KB'])
  })

  it('reports a cancel from the phone', async () => {
    const { sent, transfers } = await setup()
    const { path } = await fileOf(100)
    const job = await transfers.send(path)
    const offer = sent[0]
    if (offer?.t !== 'file.offer') throw new Error('no offer')
    await transfers.handle({ t: 'file.cancel', id: offer.id, reason: 'declined' })
    expect(await job.done).toEqual({ ok: false, reason: 'declined' })
    expect(transfers.active()).toBe(0)
  })

  it('reports a hash failure and a protocol failure', async () => {
    const { sent, transfers } = await setup()
    const { path } = await fileOf(100)
    const job = await transfers.send(path)
    const offer = sent[0]
    if (offer?.t !== 'file.offer') throw new Error('no offer')
    await transfers.handle({ t: 'file.ack', id: offer.id, offset: 999 })
    expect(await job.done).toEqual({ ok: false, reason: 'protocol' })
    expect(sent.at(-1)).toEqual({ t: 'file.cancel', id: offer.id, reason: 'protocol' })
  })

  it('cancels on request and tells the phone', async () => {
    const { sent, transfers } = await setup()
    const { path } = await fileOf(100)
    const job = await transfers.send(path)
    await job.cancel()
    expect(await job.done).toEqual({ ok: false, reason: 'cancelled' })
    const offer = sent[0]
    if (offer?.t !== 'file.offer') throw new Error('no offer')
    expect(sent.at(-1)).toEqual({ t: 'file.cancel', id: offer.id, reason: 'cancelled' })
    await job.cancel()
    expect(sent).toHaveLength(2)
  })

  it('hands an unfinished outgoing transfer back when the session ends', async () => {
    const { transfers } = await setup()
    const { path } = await fileOf(100)
    const job = await transfers.send(path)
    const states: string[] = []
    job.watch((state) => states.push(state))
    const held = await transfers.end()
    expect(held).toHaveLength(1)
    expect(states).toEqual(['waiting'])
    expect(transfers.active()).toBe(0)
    const settled = await Promise.race([job.done, Promise.resolve('pending')])
    expect(settled).toBe('pending')
    await held[0]?.fail('gave up')
    expect(await job.done).toEqual({ ok: false, reason: 'gave up' })
  })

  it('offers a held transfer again with the same id, size and hash and continues from the phone offset', async () => {
    const first = await setup()
    const { path, content } = await fileOf(CHUNK_SIZE + 10)
    const job = await first.transfers.send(path)
    const states: string[] = []
    job.watch((state) => states.push(state))
    const firstOffer = first.sent[0]
    if (firstOffer?.t !== 'file.offer') throw new Error('no offer')
    const [held] = await first.transfers.end()
    if (!held) throw new Error('nothing held')

    const second = await setup()
    await second.transfers.adopt(held)
    expect(second.sent).toEqual([firstOffer])
    expect(states).toEqual(['waiting', 'sending'])
    await second.transfers.handle({ t: 'file.ack', id: firstOffer.id, offset: CHUNK_SIZE })
    const chunk = second.sent[1]
    if (chunk?.t !== 'file.chunk') throw new Error('no chunk')
    expect(chunk.offset).toBe(CHUNK_SIZE)
    expect(chunk.data).toEqual(content.subarray(CHUNK_SIZE))
    await second.transfers.handle({ t: 'file.ack', id: firstOffer.id, offset: CHUNK_SIZE + 10 })
    await second.transfers.handle({ t: 'file.done', id: firstOffer.id })
    expect(await job.done).toEqual({ ok: true })
  })

  it('cancels an adopted transfer on request and tells the phone', async () => {
    const first = await setup()
    const { path } = await fileOf(100)
    const job = await first.transfers.send(path)
    const [held] = await first.transfers.end()
    if (!held) throw new Error('nothing held')
    const second = await setup()
    await second.transfers.adopt(held)
    await job.cancel()
    expect(await job.done).toEqual({ ok: false, reason: 'cancelled' })
    expect(second.sent.at(-1)).toMatchObject({ t: 'file.cancel', reason: 'cancelled' })
  })

  it('fails a held transfer that does not fit among three running ones', async () => {
    const first = await setup()
    const { path } = await fileOf(10)
    const job = await first.transfers.send(path)
    const [held] = await first.transfers.end()
    if (!held) throw new Error('nothing held')
    const second = await setup()
    for (let i = 0; i < 3; i++) await second.transfers.send(path)
    await second.transfers.adopt(held)
    expect(await job.done).toEqual({ ok: false, reason: 'busy' })
    await second.transfers.end()
  })

  it('does not offer a held transfer that already failed', async () => {
    const first = await setup()
    const { path } = await fileOf(10)
    const job = await first.transfers.send(path)
    const [held] = await first.transfers.end()
    if (!held) throw new Error('nothing held')
    await held.fail('cancelled')
    const second = await setup()
    await second.transfers.adopt(held)
    expect(second.sent).toEqual([])
    expect(second.transfers.active()).toBe(0)
    expect(await job.done).toEqual({ ok: false, reason: 'cancelled' })
  })

  it('can be cancelled by whoever holds it', async () => {
    const { transfers } = await setup()
    const { path } = await fileOf(10)
    const job = await transfers.send(path)
    const [held] = await transfers.end()
    if (!held) throw new Error('nothing held')
    let called = 0
    held.cancel = async () => {
      called += 1
    }
    await job.cancel()
    expect(called).toBe(1)
    await held.fail('x')
  })

  it('tells whether the file is unchanged', async () => {
    const { transfers } = await setup()
    const { path } = await fileOf(10)
    await transfers.send(path)
    const [held] = await transfers.end()
    if (!held) throw new Error('nothing held')
    expect(await held.unchanged()).toBe(true)
    await writeFile(path, 'changed!!!!!!')
    expect(await held.unchanged()).toBe(false)
    await held.fail('x')
  })

  it('refuses when three transfers are already running', async () => {
    const { transfers } = await setup()
    const { path } = await fileOf(10)
    for (let i = 0; i < 3; i++) await transfers.send(path)
    await expect(transfers.send(path)).rejects.toThrow('too many transfers')
    await transfers.end()
  })

  it('passes a file error through without leaving a transfer behind', async () => {
    const { transfers } = await setup()
    const dir = await scratchDir()
    await expect(transfers.send(join(dir, 'missing'))).rejects.toThrow('ENOENT')
    expect(transfers.active()).toBe(0)
  })

  it('ignores chunks, offers and done for a file it is sending', async () => {
    const { sent, transfers } = await setup()
    const { path } = await fileOf(10)
    await transfers.send(path)
    const offer = sent[0]
    if (offer?.t !== 'file.offer') throw new Error('no offer')
    sent.length = 0
    await transfers.handle({ t: 'file.chunk', id: offer.id, offset: 0, data: bytes('x') })
    expect(sent).toEqual([{ t: 'file.cancel', id: offer.id, reason: 'unknown' }])
    sent.length = 0
    await transfers.handle(offer)
    expect(kinds(sent)).toEqual(['cancel:busy'])
    await transfers.end()
  })

  it('does not treat an ack as input for an incoming file', async () => {
    const { sent, transfers } = await setup()
    const offer = await offerOf('i.bin', bytes('abcd'))
    await transfers.handle(offer)
    sent.length = 0
    await transfers.handle({ t: 'file.ack', id: offer.id, offset: 0 })
    await transfers.handle({ t: 'file.done', id: offer.id })
    expect(sent).toEqual([])
    expect(transfers.active()).toBe(1)
    await transfers.end()
  })
})
