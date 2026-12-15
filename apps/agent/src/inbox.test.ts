import { chmod, mkdir, readdir, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type FileMessage, randomId, sha256, toBase64Url } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { FakeTimers } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { createInbox, type Incoming, safeJoin } from './inbox.ts'
import { makeLogger } from './log.ts'

const HOUR = 3_600_000

async function setup() {
  const dir = await scratchDir()
  const timers = new FakeTimers()
  const lines: string[] = []
  const inbox = createInbox({
    downloads: async () => dir,
    timers,
    log: makeLogger((line) => lines.push(line)),
  })
  return { dir, timers, lines, inbox }
}

async function offerFor(name: string, content: Uint8Array<ArrayBuffer>, id = randomId()) {
  return {
    t: 'file.offer' as const,
    id,
    name,
    size: content.length,
    sha256: toBase64Url(await sha256(content)),
  }
}

function chunk(id: string, offset: number, data: Uint8Array<ArrayBuffer>): FileMessage {
  return { t: 'file.chunk', id, offset, data }
}

async function receive(
  incoming: Incoming,
  id: string,
  content: Uint8Array<ArrayBuffer>,
): Promise<FileMessage[]> {
  const out: FileMessage[] = []
  for (let at = 0; at < content.length; at += 4) {
    out.push(...(await incoming.receiver.handle(chunk(id, at, content.subarray(at, at + 4)))))
  }
  return out
}

const text = (s: string) => new TextEncoder().encode(s)

describe('inbox transfers', () => {
  it('receives a file under its own name and removes the part file', async () => {
    const { dir, inbox } = await setup()
    const content = text('hello world')
    const offer = await offerFor('note.txt', content)
    const incoming = await inbox.open(offer)
    expect(await incoming.receiver.handle(offer)).toEqual([
      { t: 'file.ack', id: offer.id, offset: 0 },
    ])
    const out = await receive(incoming, offer.id, content)
    expect(out.at(-1)).toEqual({ t: 'file.done', id: offer.id })
    expect(await readdir(dir)).toHaveLength(1)
    expect(await incoming.finish()).toBe('note.txt')
    expect(await readdir(dir)).toEqual(['note.txt'])
    expect(await readFile(join(dir, 'note.txt'), 'utf8')).toBe('hello world')
  })

  it('writes to a .part file beside the target until the hash matches', async () => {
    const { dir, inbox } = await setup()
    const content = text('abcdefgh')
    const offer = await offerFor('a.bin', content)
    const incoming = await inbox.open(offer)
    await incoming.receiver.handle(offer)
    await incoming.receiver.handle(chunk(offer.id, 0, content.subarray(0, 4)))
    const [part] = await readdir(dir)
    expect(part).toMatch(/^a\.bin\.cp-[A-Za-z0-9_-]{12}\.part$/)
    expect((await stat(join(dir, part ?? ''))).mode & 0o777).toBe(0o600)
    await incoming.release()
  })

  it('never overwrites: uses name (1).ext, then (2)', async () => {
    const { dir, inbox } = await setup()
    await writeFile(join(dir, 'a.txt'), 'mine')
    for (const expected of ['a (1).txt', 'a (2).txt']) {
      const content = text('new')
      const offer = await offerFor('a.txt', content)
      const incoming = await inbox.open(offer)
      await incoming.receiver.handle(offer)
      await receive(incoming, offer.id, content)
      expect(await incoming.finish()).toBe(expected)
    }
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('mine')
    expect(await readdir(dir)).toEqual(['a (1).txt', 'a (2).txt', 'a.txt'])
  })

  it('never follows a name out of the folder', async () => {
    const { dir, inbox } = await setup()
    const content = text('x')
    const offer = await offerFor('../../etc/cron.d/evil', content)
    const incoming = await inbox.open(offer)
    await incoming.receiver.handle(offer)
    await receive(incoming, offer.id, content)
    expect(await incoming.finish()).toBe('.._.._etc_cron.d_evil')
    expect(await readdir(dir)).toEqual(['.._.._etc_cron.d_evil'])
  })

  it('does not write through a symlink that sits where the target name would be', async () => {
    const { dir, inbox } = await setup()
    const outside = await scratchDir()
    await symlink(join(outside, 'victim'), join(dir, 'link.txt'))
    const content = text('x')
    const offer = await offerFor('link.txt', content)
    const incoming = await inbox.open(offer)
    await incoming.receiver.handle(offer)
    await receive(incoming, offer.id, content)
    expect(await incoming.finish()).toBe('link (1).txt')
    expect(await readdir(outside)).toEqual([])
  })

  it('renames Windows device names', async () => {
    const { dir, inbox } = await setup()
    const content = text('x')
    const offer = await offerFor('NUL.txt', content)
    const incoming = await inbox.open(offer)
    await incoming.receiver.handle(offer)
    await receive(incoming, offer.id, content)
    expect(await incoming.finish()).toBe('_NUL.txt')
    expect(await readdir(dir)).toEqual(['_NUL.txt'])
  })

  it('resumes from the bytes already held when the same file is offered again', async () => {
    const { dir, inbox } = await setup()
    const content = text('0123456789abcdef')
    const offer = await offerFor('big.bin', content)
    const first = await inbox.open(offer)
    await first.receiver.handle(offer)
    await first.receiver.handle(chunk(offer.id, 0, content.subarray(0, 8)))
    await first.release()
    const second = await inbox.open(offer)
    expect(await second.receiver.handle(offer)).toEqual([
      { t: 'file.ack', id: offer.id, offset: 8 },
    ])
    const out = await second.receiver.handle(chunk(offer.id, 8, content.subarray(8)))
    expect(out.at(-1)).toEqual({ t: 'file.done', id: offer.id })
    expect(await second.finish()).toBe('big.bin')
    expect(await readFile(join(dir, 'big.bin'), 'utf8')).toBe('0123456789abcdef')
  })

  it('starts over when the offered size or hash differs from the part file', async () => {
    const { inbox } = await setup()
    const content = text('0123456789abcdef')
    const offer = await offerFor('big.bin', content)
    const first = await inbox.open(offer)
    await first.receiver.handle(offer)
    await first.receiver.handle(chunk(offer.id, 0, content.subarray(0, 8)))
    await first.release()
    const other = await offerFor('big.bin', text('another file'), offer.id)
    const second = await inbox.open(other)
    expect(await second.receiver.handle(other)).toEqual([
      { t: 'file.ack', id: other.id, offset: 0 },
    ])
    await second.discard()
  })

  it('starts over when the part file is larger than the offered size', async () => {
    const { dir, inbox } = await setup()
    const content = text('abc')
    const offer = await offerFor('s.bin', content)
    const first = await inbox.open(offer)
    await first.receiver.handle(offer)
    await first.receiver.handle(chunk(offer.id, 0, content))
    await first.release()
    const [part] = await readdir(dir)
    await writeFile(join(dir, part ?? ''), 'far too long for this file')
    const second = await inbox.open(offer)
    expect(await second.receiver.handle(offer)).toEqual([
      { t: 'file.ack', id: offer.id, offset: 0 },
    ])
    await second.discard()
  })

  it('starts over when the part file is more than an hour old', async () => {
    const { dir, inbox, timers } = await setup()
    const content = text('0123456789')
    const offer = await offerFor('old.bin', content)
    const first = await inbox.open(offer)
    await first.receiver.handle(offer)
    await first.receiver.handle(chunk(offer.id, 0, content.subarray(0, 4)))
    await first.release()
    const [part] = await readdir(dir)
    const old = (timers.now() - HOUR - 1000) / 1000
    await utimes(join(dir, part ?? ''), old, old)
    const second = await inbox.open(offer)
    expect(await second.receiver.handle(offer)).toEqual([
      { t: 'file.ack', id: offer.id, offset: 0 },
    ])
    await second.discard()
  })

  it('discard removes the part file, and a second discard is harmless', async () => {
    const { dir, inbox } = await setup()
    const content = text('abcdefgh')
    const offer = await offerFor('d.bin', content)
    const incoming = await inbox.open(offer)
    await incoming.receiver.handle(offer)
    await incoming.receiver.handle(chunk(offer.id, 0, content.subarray(0, 4)))
    await incoming.discard()
    await incoming.discard()
    expect(await readdir(dir)).toEqual([])
  })

  it('release before any write leaves nothing behind', async () => {
    const { dir, inbox } = await setup()
    const offer = await offerFor('n.bin', text('abc'))
    const incoming = await inbox.open(offer)
    await incoming.release()
    expect(await readdir(dir)).toEqual([])
  })

  it('reports an io failure to the receiver when the folder disappears', async () => {
    const { inbox } = await setup()
    const missing = createInbox({
      downloads: async () => '/nonexistent-copy-pasta-dir',
      timers: new FakeTimers(),
      log: () => undefined,
    })
    const content = text('abcd')
    const offer = await offerFor('x.bin', content)
    const incoming = await missing.open(offer)
    await incoming.receiver.handle(offer)
    expect(await incoming.receiver.handle(chunk(offer.id, 0, content))).toEqual([
      { t: 'file.cancel', id: offer.id, reason: 'io' },
    ])
    expect(inbox).toBeDefined()
  })

  it('fails to finish when the part file has gone, and leaves no placeholder', async () => {
    const { dir, inbox } = await setup()
    const content = text('abcd')
    const offer = await offerFor('gone.bin', content)
    const incoming = await inbox.open(offer)
    await incoming.receiver.handle(offer)
    await receive(incoming, offer.id, content)
    await incoming.discard()
    await expect(incoming.finish()).rejects.toThrow('ENOENT')
    expect(await readdir(dir)).toEqual([])
  })

  it('gives up after too many name collisions', async () => {
    const { dir, inbox } = await setup()
    await writeFile(join(dir, 'c.txt'), '')
    for (let n = 1; n <= 100; n++) await writeFile(join(dir, `c (${n}).txt`), '')
    const content = text('abcd')
    const offer = await offerFor('c.txt', content)
    const incoming = await inbox.open(offer)
    await incoming.receiver.handle(offer)
    await receive(incoming, offer.id, content)
    await expect(incoming.finish()).rejects.toThrow('no free name')
    await incoming.discard()
  })

  it('passes a failure to create the placeholder through', async () => {
    const { dir, inbox } = await setup()
    const content = text('abcd')
    const offer = await offerFor('p.txt', content)
    const incoming = await inbox.open(offer)
    await incoming.receiver.handle(offer)
    await receive(incoming, offer.id, content)
    await chmod(dir, 0o500)
    await expect(incoming.finish()).rejects.toThrow('EACCES')
    await chmod(dir, 0o700)
    await incoming.discard()
  })
})

describe('inbox sweep', () => {
  async function seed(dir: string, timers: FakeTimers) {
    const old = (timers.now() - HOUR - 1000) / 1000
    const fresh = (timers.now() - HOUR + 60_000) / 1000
    const names = {
      stale: 'a.txt.cp-AAAAAAAAAAAA.part',
      fresh: 'b.txt.cp-BBBBBBBBBBBB.part',
      foreign: 'c.txt.part',
      almost: 'd.txt.cp-short.part',
      user: 'e.txt',
    }
    for (const name of Object.values(names)) await writeFile(join(dir, name), 'x')
    await utimes(join(dir, names.stale), old, old)
    await utimes(join(dir, names.foreign), old, old)
    await utimes(join(dir, names.almost), old, old)
    await utimes(join(dir, names.user), old, old)
    await utimes(join(dir, names.fresh), fresh, fresh)
    return names
  }

  it('deletes our part files older than an hour and nothing else', async () => {
    const { dir, inbox, timers } = await setup()
    const names = await seed(dir, timers)
    await mkdir(join(dir, 'dir.cp-CCCCCCCCCCCC.part'))
    await symlink('/etc/hostname', join(dir, 'link.cp-DDDDDDDDDDDD.part'))
    expect(await inbox.sweep()).toBe(1)
    expect((await readdir(dir)).sort()).toEqual(
      [
        names.almost,
        names.foreign,
        names.fresh,
        names.user,
        'dir.cp-CCCCCCCCCCCC.part',
        'link.cp-DDDDDDDDDDDD.part',
      ].sort(),
    )
  })

  it('sweeps at start and every 10 minutes until stopped', async () => {
    const { dir, inbox, timers } = await setup()
    const names = await seed(dir, timers)
    const stop = inbox.start()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await readdir(dir)).not.toContain(names.stale)
    const again = 'z.txt.cp-ZZZZZZZZZZZZ.part'
    await writeFile(join(dir, again), 'x')
    const old = (timers.now() - 2 * HOUR) / 1000
    await utimes(join(dir, again), old, old)
    timers.advance(10 * 60_000)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(await readdir(dir)).not.toContain(again)
    stop()
    expect(timers.pending).toBe(0)
  })

  it('logs and carries on when the folder cannot be read', async () => {
    const { lines, timers } = await setup()
    const broken = createInbox({
      downloads: async () => '/nonexistent-copy-pasta-dir',
      timers,
      log: makeLogger((line) => lines.push(line)),
    })
    const stop = broken.start()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(lines).toEqual(['inbox.sweep_failed code=ENOENT'])
    stop()
  })
})

describe('safeJoin', () => {
  it('joins a plain name', () => {
    expect(safeJoin('/d', 'a.txt')).toBe('/d/a.txt')
  })

  it.each(['../a', 'a/b', '/etc/passwd', '..', '.', ''])('refuses %j', (name) => {
    expect(() => safeJoin('/d', name)).toThrow('name escapes the folder')
  })
})
