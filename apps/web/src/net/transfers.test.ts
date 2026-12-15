import {
  CHUNK_SIZE,
  type FileMessage,
  FileSender,
  MAX_FILE_SIZE,
  randomId,
  sha256,
  toBase64Url,
} from '@copy-pasta/protocol'
import { describe, expect, it, vi } from 'vitest'
import { AgentFiles, blobBytes, fileOf, isFileMessage, type Sent } from '../../test/fake-files.ts'
import { until } from '../../test/until.ts'
import { createTransfers, TooLargeError } from './transfers.ts'

function setup() {
  const sent: Sent[] = []
  const state = { connected: true }
  const transfers = createTransfers({
    send: (message) => {
      if (!state.connected) return false
      sent.push(message)
      agent.fromPhone(message)
      return true
    },
  })
  const agent: AgentFiles = new AgentFiles((message) => {
    transfers.handle(message)
  })
  const first = () => transfers.getSnapshot()[0]
  return { sent, state, transfers, agent, first }
}

describe('sending', () => {
  it('offers, sends every chunk, and finishes with the agent holding the same bytes', async () => {
    const s = setup()
    const { file, bytes } = fileOf(2 * CHUNK_SIZE + 5, 'report.pdf')
    await s.transfers.sendFile(file)
    expect(s.sent[0]).toMatchObject({ t: 'file.offer', name: 'report.pdf', size: bytes.length })
    await until(() => s.first()?.status === 'done')
    expect(s.first()).toMatchObject({
      direction: 'send',
      progress: bytes.length,
      size: bytes.length,
    })
    expect(s.agent.stored.get((s.sent[0] as { id: string }).id)?.data).toEqual(bytes)
  })

  it('sends an empty file', async () => {
    const s = setup()
    await s.transfers.sendFile(fileOf(0).file)
    await until(() => s.first()?.status === 'done')
  })

  it('names an unnamed file and trims a very long name', async () => {
    const s = setup()
    await s.transfers.sendFile(fileOf(3, '').file)
    await s.transfers.sendFile(fileOf(3, 'x'.repeat(300)).file)
    const names = s.sent.flatMap((m) => (m.t === 'file.offer' ? [m.name] : []))
    expect(names).toEqual(['file', 'x'.repeat(255)])
  })

  it('refuses a file over 100 MB before reading it', async () => {
    const s = setup()
    const arrayBuffer = vi.fn()
    const huge = { name: 'big.iso', size: MAX_FILE_SIZE + 1, arrayBuffer } as unknown as File
    await expect(s.transfers.sendFile(huge)).rejects.toBeInstanceOf(TooLargeError)
    expect(arrayBuffer).not.toHaveBeenCalled()
    expect(s.sent).toEqual([])
    expect(s.transfers.getSnapshot()).toEqual([])
  })

  it('accepts a file of exactly 100 MB by size alone', async () => {
    const s = setup()
    const edge = {
      name: 'edge',
      size: MAX_FILE_SIZE,
      arrayBuffer: () => Promise.reject(new Error('stop')),
    }
    await expect(s.transfers.sendFile(edge as unknown as File)).rejects.toThrow('stop')
  })

  it('does not list a file it could not read', async () => {
    const s = setup()
    const broken = { name: 'x', size: 3, arrayBuffer: () => Promise.reject(new Error('read')) }
    await expect(s.transfers.sendFile(broken as unknown as File)).rejects.toThrow('read')
    expect(s.transfers.getSnapshot()).toEqual([])
  })

  it('cancels and tells the laptop, ignoring late acknowledgements', async () => {
    const s = setup()
    s.agent.dropChunksAfter = 0
    await s.transfers.sendFile(fileOf(CHUNK_SIZE * 2).file)
    await until(() => s.sent.length === 3)
    const id = s.first()?.id ?? ''
    s.transfers.cancel(id)
    expect(s.first()).toMatchObject({ status: 'cancelled' })
    expect(s.sent.at(-1)).toEqual({ t: 'file.cancel', id, reason: 'cancelled' })
    s.transfers.handle({ t: 'file.ack', id, offset: CHUNK_SIZE })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(s.first()?.status).toBe('cancelled')
  })

  it('ignores a data chunk sent to an upload', async () => {
    const s = setup()
    s.agent.dropChunksAfter = 0
    await s.transfers.sendFile(fileOf(CHUNK_SIZE * 2).file)
    await until(() => s.sent.length === 3)
    s.transfers.handle({
      t: 'file.chunk',
      id: s.first()?.id ?? '',
      offset: 0,
      data: new Uint8Array(1),
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(s.first()?.status).toBe('active')
  })

  it('shows the reason when the laptop cancels', async () => {
    const s = setup()
    s.agent.dropChunksAfter = 0
    await s.transfers.sendFile(fileOf(CHUNK_SIZE * 2).file)
    await until(() => s.sent.length === 3)
    s.transfers.handle({ t: 'file.cancel', id: s.first()?.id ?? '', reason: 'disk full' })
    await until(() => s.first()?.status === 'cancelled')
    expect(s.first()?.reason).toBe('disk full')
  })

  it('fails the upload when the laptop says it is done too early', async () => {
    const s = setup()
    s.agent.dropChunksAfter = 0
    await s.transfers.sendFile(fileOf(CHUNK_SIZE + 1).file)
    await until(() => s.sent.length === 3)
    s.transfers.handle({ t: 'file.done', id: s.first()?.id ?? '' })
    await until(() => s.first()?.status === 'failed')
    expect(s.first()?.reason).toBe('protocol')
  })

  it('fails the transfer when the file cannot be read mid-way', async () => {
    const s = setup()
    const { file } = fileOf(CHUNK_SIZE * 2)
    let reads = 0
    const flaky = Object.assign(file, {
      slice: () => ({ arrayBuffer: () => Promise.reject(new Error('gone')) }),
    })
    const original = file.arrayBuffer.bind(file)
    flaky.arrayBuffer = () => (reads++ === 0 ? original() : Promise.reject(new Error('gone')))
    await s.transfers.sendFile(flaky)
    await until(() => s.first()?.status === 'failed')
    expect(s.first()?.reason).toBe('io')
  })

  it('keeps the transfer paused when there is no connection, and offers it on resume', async () => {
    const s = setup()
    s.state.connected = false
    await s.transfers.sendFile(fileOf(10).file)
    expect(s.first()?.status).toBe('paused')
    s.state.connected = true
    s.transfers.resume()
    await until(() => s.first()?.status === 'done')
  })

  it('resumes from what the laptop already holds after a reconnect', async () => {
    const s = setup()
    s.agent.dropChunksAfter = 2
    const { file, bytes } = fileOf(CHUNK_SIZE * 4)
    await s.transfers.sendFile(file)
    await until(() => s.first()?.progress === CHUNK_SIZE * 2)
    s.transfers.pause()
    expect(s.first()?.status).toBe('paused')
    s.agent.dropChunksAfter = Number.POSITIVE_INFINITY
    s.transfers.resume()
    await until(() => s.first()?.status === 'done')
    const offers = s.sent.filter((m) => m.t === 'file.offer')
    expect(offers).toHaveLength(2)
    expect(offers[0]).toEqual(offers[1])
    const chunkOffsets = s.sent.flatMap((m) => (m.t === 'file.chunk' ? [m.offset] : []))
    expect(chunkOffsets.filter((o) => o === 0)).toHaveLength(1)
    expect(s.agent.stored.get(s.first()?.id ?? '')?.data).toEqual(bytes)
  })

  it('does not restart a finished or cancelled transfer on resume', async () => {
    const s = setup()
    await s.transfers.sendFile(fileOf(10).file)
    await until(() => s.first()?.status === 'done')
    const count = s.sent.length
    s.transfers.resume()
    s.transfers.pause()
    expect(s.sent).toHaveLength(count)
    expect(s.first()?.status).toBe('done')
  })

  it('ignores laptop messages about files it does not know', async () => {
    const s = setup()
    const id = randomId()
    s.transfers.handle({ t: 'file.ack', id, offset: 0 })
    s.transfers.handle({ t: 'file.done', id })
    s.transfers.handle({ t: 'file.cancel', id, reason: 'x' })
    s.transfers.handle({ t: 'file.chunk', id, offset: 0, data: new Uint8Array(1) })
    s.transfers.handle({ t: 'ok', re: 'x' })
    expect(s.transfers.getSnapshot()).toEqual([])
    expect(s.sent).toEqual([])
  })

  it('tells subscribers about changes until they unsubscribe', async () => {
    const s = setup()
    const listener = vi.fn()
    const off = s.transfers.subscribe(listener)
    await s.transfers.sendFile(fileOf(3).file)
    expect(listener).toHaveBeenCalled()
    off()
    await until(() => s.first()?.status === 'done')
    const calls = listener.mock.calls.length
    s.transfers.cancel('unknown')
    s.transfers.pause()
    expect(listener.mock.calls).toHaveLength(calls)
  })
})

describe('receiving', () => {
  it('waits for Accept, then receives and builds a file to save', async () => {
    const s = setup()
    const content = new Uint8Array(CHUNK_SIZE + 10).map((_, i) => i % 200)
    const id = await s.agent.offer(content, 'notes.txt')
    await until(() => s.first() !== undefined)
    expect(s.first()).toMatchObject({
      id,
      name: 'notes.txt',
      direction: 'receive',
      status: 'offered',
      size: content.length,
    })
    expect(s.sent).toEqual([])

    s.transfers.accept(id)
    await until(() => s.first()?.status === 'done')
    expect(s.first()?.progress).toBe(content.length)
    expect(await blobBytes(s.first()?.blob)).toEqual(content)
  })

  it('declines an offer and tells the laptop', async () => {
    const s = setup()
    const id = await s.agent.offer(new Uint8Array(5), 'x')
    await until(() => s.first() !== undefined)
    s.transfers.decline(id)
    expect(s.first()?.status).toBe('cancelled')
    expect(s.sent).toEqual([{ t: 'file.cancel', id, reason: 'declined' }])
  })

  it('ignores accept and decline for an unknown or already handled transfer', async () => {
    const s = setup()
    s.transfers.accept('nope')
    s.transfers.decline('nope')
    const id = await s.agent.offer(new Uint8Array(5), 'x')
    await until(() => s.first() !== undefined)
    s.transfers.accept(id)
    await until(() => s.first()?.status === 'done')
    const count = s.sent.length
    s.transfers.accept(id)
    s.transfers.decline(id)
    expect(s.sent).toHaveLength(count)
  })

  it('fails with the reason when the laptop sends different bytes than it promised', async () => {
    const s = setup()
    const id = await s.agent.offer(new Uint8Array(5).fill(1), 'x', await sha256(new Uint8Array(5)))
    await until(() => s.first() !== undefined)
    s.transfers.accept(id)
    await until(() => s.first()?.status === 'failed')
    expect(s.first()?.reason).toBe('hash')
  })

  it('cancels an active download', async () => {
    const s = setup()
    s.agent.stallAfter = 1
    const id = await s.agent.offer(new Uint8Array(CHUNK_SIZE * 6), 'big')
    await until(() => s.first() !== undefined)
    s.transfers.accept(id)
    await until(() => (s.first()?.progress ?? 0) === CHUNK_SIZE * 4)
    s.transfers.cancel(id)
    expect(s.first()?.status).toBe('cancelled')
    expect(s.sent.at(-1)).toEqual({ t: 'file.cancel', id, reason: 'cancelled' })
  })

  it('shows when the laptop cancels a download', async () => {
    const s = setup()
    s.agent.stallAfter = 1
    const id = await s.agent.offer(new Uint8Array(CHUNK_SIZE * 6), 'big')
    await until(() => s.first() !== undefined)
    s.transfers.accept(id)
    await until(() => (s.first()?.progress ?? 0) === CHUNK_SIZE * 4)
    s.transfers.handle({ t: 'file.cancel', id, reason: 'moved' })
    await until(() => s.first()?.status === 'cancelled')
    expect(s.first()?.reason).toBe('moved')
  })

  it('resumes a paused download when the laptop offers the same file again', async () => {
    const s = setup()
    s.agent.stallAfter = 1
    const content = new Uint8Array(CHUNK_SIZE * 6).map((_, i) => i % 97)
    const id = await s.agent.offer(content, 'big')
    await until(() => s.first() !== undefined)
    s.transfers.accept(id)
    await until(() => (s.first()?.progress ?? 0) === CHUNK_SIZE * 4)
    s.transfers.pause()
    expect(s.first()?.status).toBe('paused')
    s.agent.stallAfter = Number.POSITIVE_INFINITY
    const again = new FileSender({
      id,
      name: 'big',
      size: content.length,
      sha256: await sha256(content),
      read: async (offset, length) => content.slice(offset, offset + length),
    })
    s.agent.senders.set(id, again)
    s.transfers.handle(again.offer())
    await until(() => s.first()?.status === 'done')
    expect(s.sent).toContainEqual({ t: 'file.ack', id, offset: CHUNK_SIZE * 4 })
    expect(await blobBytes(s.first()?.blob)).toEqual(content)
  })

  it('keeps a chunk that was being written when the connection dropped', async () => {
    const s = setup()
    s.agent.stallAfter = 1
    const content = new Uint8Array(CHUNK_SIZE * 6).map((_, i) => i % 89)
    const id = await s.agent.offer(content, 'big')
    await until(() => s.first() !== undefined)
    s.transfers.accept(id)
    await until(() => (s.first()?.progress ?? 0) === CHUNK_SIZE * 4)
    s.transfers.handle({
      t: 'file.chunk',
      id,
      offset: CHUNK_SIZE * 4,
      data: content.slice(CHUNK_SIZE * 4, CHUNK_SIZE * 5),
    })
    s.transfers.pause()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(s.first()?.progress).toBe(CHUNK_SIZE * 4)
    s.agent.stallAfter = Number.POSITIVE_INFINITY
    const again = new FileSender({
      id,
      name: 'big',
      size: content.length,
      sha256: await sha256(content),
      read: async (offset, length) => content.slice(offset, offset + length),
    })
    s.agent.senders.set(id, again)
    s.transfers.handle(again.offer())
    await until(() => s.first()?.status === 'done')
    expect(s.sent).toContainEqual({ t: 'file.ack', id, offset: CHUNK_SIZE * 5 })
    expect(await blobBytes(s.first()?.blob)).toEqual(content)
  })

  it('stays cancelled when the user cancels while a resume is waiting', async () => {
    const s = setup()
    s.agent.stallAfter = 1
    const content = new Uint8Array(CHUNK_SIZE * 6)
    const id = await s.agent.offer(content, 'big')
    await until(() => s.first() !== undefined)
    s.transfers.accept(id)
    await until(() => (s.first()?.progress ?? 0) === CHUNK_SIZE * 4)
    s.transfers.pause()
    const again = new FileSender({
      id,
      name: 'big',
      size: content.length,
      sha256: await sha256(content),
      read: async (offset, length) => content.slice(offset, offset + length),
    })
    s.transfers.handle(again.offer())
    s.transfers.cancel(id)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(s.first()?.status).toBe('cancelled')
  })

  it('ignores a repeated offer for a transfer that is not paused', async () => {
    const s = setup()
    const id = await s.agent.offer(new Uint8Array(5), 'x')
    await until(() => s.first() !== undefined)
    const again: FileMessage = {
      t: 'file.offer',
      id,
      name: 'x',
      size: 5,
      sha256: toBase64Url(new Uint8Array(32)),
    }
    s.transfers.handle(again)
    expect(s.transfers.getSnapshot()).toHaveLength(1)
    expect(s.first()?.status).toBe('offered')
  })

  it('shows when the laptop withdraws an offer', async () => {
    const s = setup()
    const id = await s.agent.offer(new Uint8Array(5), 'x')
    await until(() => s.first() !== undefined)
    s.transfers.handle({ t: 'file.cancel', id, reason: 'changed my mind' })
    expect(s.first()).toMatchObject({ status: 'cancelled', reason: 'changed my mind' })
  })

  it('treats cancel on an unanswered offer as a decline', async () => {
    const s = setup()
    const id = await s.agent.offer(new Uint8Array(5), 'x')
    await until(() => s.first() !== undefined)
    s.transfers.cancel(id)
    expect(s.sent).toEqual([{ t: 'file.cancel', id, reason: 'declined' }])
  })

  it('ignores chunks for a file the user has not accepted', async () => {
    const s = setup()
    const id = await s.agent.offer(new Uint8Array(CHUNK_SIZE), 'x')
    await until(() => s.first() !== undefined)
    s.transfers.handle({ t: 'file.chunk', id, offset: 0, data: new Uint8Array(1) })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(s.first()).toMatchObject({ status: 'offered', progress: 0 })
  })

  it('fails a download when the laptop breaks the protocol', async () => {
    const s = setup()
    s.agent.stallAfter = 1
    const id = await s.agent.offer(new Uint8Array(CHUNK_SIZE * 6), 'x')
    await until(() => s.first() !== undefined)
    s.transfers.accept(id)
    await until(() => (s.first()?.progress ?? 0) === CHUNK_SIZE * 4)
    s.transfers.handle({ t: 'file.done', id })
    await until(() => s.first()?.status === 'failed')
    expect(s.first()?.reason).toBe('protocol')
  })

  it('does not choke when a message for a transfer arrives after it ended', async () => {
    const s = setup()
    const id = await s.agent.offer(new Uint8Array(5), 'x')
    await until(() => s.first() !== undefined)
    s.transfers.accept(id)
    await until(() => s.first()?.status === 'done')
    s.transfers.handle({ t: 'file.chunk', id, offset: 0, data: new Uint8Array(1) })
    s.transfers.handle({ t: 'file.done', id })
    expect(s.first()?.status).toBe('done')
    expect(isFileMessage({ t: 'ok', re: 'x' })).toBe(false)
  })
})
