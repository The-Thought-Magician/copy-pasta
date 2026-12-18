import { chmod, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { KEEP, openActivity, sizeText } from './activity.ts'

const phone = { id: 'dev-1', name: 'My Pixel' }
const other = { id: 'dev-2', name: 'Tablet' }

async function open(dir: string, start = 1000) {
  const path = join(dir, 'activity.jsonl')
  const logged: string[] = []
  let time = start
  const activity = await openActivity(path, {
    now: () => time++,
    log: (event, fields) => logged.push(`${event} ${JSON.stringify(fields ?? {})}`),
  })
  return { activity, path, logged }
}

const lineOf = (at: number, id = 'dev-1', action = 'clip.read') =>
  JSON.stringify({ at, id, name: 'n', action, detail: '' })

describe('activity log', () => {
  it('starts empty and creates no file until something happens', async () => {
    const dir = await scratchDir()
    const { activity, path } = await open(dir)
    expect(activity.list()).toEqual([])
    await expect(stat(path)).rejects.toThrow()
  })

  it('writes one JSON line per action to a 0600 file, newest first when listed', async () => {
    const dir = await scratchDir()
    const { activity, path } = await open(dir)
    await activity.record(phone, 'clip.read')
    await activity.record(other, 'link.opened', 'example.com')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const lines = (await readFile(path, 'utf8')).trimEnd().split('\n')
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { at: 1000, id: 'dev-1', name: 'My Pixel', action: 'clip.read', detail: '' },
      { at: 1001, id: 'dev-2', name: 'Tablet', action: 'link.opened', detail: 'example.com' },
    ])
    expect(activity.list().map((entry) => entry.action)).toEqual(['link.opened', 'clip.read'])
  })

  it('filters by device and limits the count', async () => {
    const dir = await scratchDir()
    const { activity } = await open(dir)
    for (let i = 0; i < 5; i++) await activity.record(i % 2 ? other : phone, 'clip.read')
    expect(activity.list('dev-2').map((entry) => entry.at)).toEqual([1003, 1001])
    expect(activity.list(undefined, 2).map((entry) => entry.at)).toEqual([1004, 1003])
  })

  it('cuts a long name and detail', async () => {
    const dir = await scratchDir()
    const { activity } = await open(dir)
    await activity.record({ id: 'a', name: 'n'.repeat(80) }, 'link.opened', 'h'.repeat(500))
    const [entry] = activity.list()
    expect(entry?.name).toHaveLength(64)
    expect(entry?.detail).toHaveLength(100)
  })

  it('loads the file again and skips lines it cannot read', async () => {
    const dir = await scratchDir()
    const path = join(dir, 'activity.jsonl')
    await writeFile(
      path,
      `${lineOf(1)}\nnot json\n{"at":"x"}\n\n${lineOf(2, 'dev-2')}\n${lineOf(3, 'dev-1', 'connected')}\n`,
      { mode: 0o600 },
    )
    const { activity } = await open(dir)
    expect(activity.list().map((entry) => entry.at)).toEqual([3, 2, 1])
    expect((await readFile(path, 'utf8')).split('\n').filter(Boolean)).toHaveLength(3)
  })

  it('repairs a line that a crash cut short, so the next line stays whole', async () => {
    const dir = await scratchDir()
    const path = join(dir, 'activity.jsonl')
    await writeFile(path, `${lineOf(1)}\n{"at":2,"id":"de`, { mode: 0o600 })
    const { activity } = await open(dir)
    await activity.record(phone, 'clip.read')
    const lines = (await readFile(path, 'utf8')).trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow()
  })

  it('keeps only the newest 1000 in memory and rewrites the file after 100 more', async () => {
    const dir = await scratchDir()
    const path = join(dir, 'activity.jsonl')
    await writeFile(path, Array.from({ length: 1200 }, (_, i) => `${lineOf(i)}\n`).join(''), {
      mode: 0o600,
    })
    const { activity } = await open(dir)
    expect(activity.list(undefined, 5000)).toHaveLength(KEEP)
    expect(activity.list()[0]?.at).toBe(1199)
    expect((await readFile(path, 'utf8')).split('\n').filter(Boolean)).toHaveLength(KEEP)
    for (let i = 0; i < 100; i++) await activity.record(phone, 'clip.read')
    expect((await readFile(path, 'utf8')).split('\n').filter(Boolean)).toHaveLength(KEEP + 100)
    await activity.record(phone, 'clip.read')
    const lines = (await readFile(path, 'utf8')).split('\n').filter(Boolean)
    expect(lines).toHaveLength(KEEP)
    expect(JSON.parse(lines.at(-1) as string).at).toBe(1000 + 100)
    expect(activity.list(undefined, 5000)).toHaveLength(KEEP)
  })

  it('does not write a line twice when records queue up across a rewrite', async () => {
    const dir = await scratchDir()
    const path = join(dir, 'activity.jsonl')
    await writeFile(path, Array.from({ length: 1100 }, (_, i) => `${lineOf(i)}\n`).join(''), {
      mode: 0o600,
    })
    const { activity } = await open(dir, 5000)
    await Promise.all(Array.from({ length: 5 }, () => activity.record(phone, 'clip.read')))
    const ats = (await readFile(path, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line).at)
    expect(new Set(ats).size).toBe(ats.length)
    expect(ats.at(-1)).toBe(5004)
  })

  it('remembers when a device was last connected or disconnected', async () => {
    const dir = await scratchDir()
    const path = join(dir, 'activity.jsonl')
    await writeFile(path, `${lineOf(5, 'dev-1', 'connected')}\n${lineOf(9, 'dev-2')}\n`, {
      mode: 0o600,
    })
    const { activity } = await open(dir)
    expect(activity.lastSeen('dev-1')).toBe(5)
    expect(activity.lastSeen('dev-2')).toBeUndefined()
    await activity.record(phone, 'clip.read')
    expect(activity.lastSeen('dev-1')).toBe(5)
    await activity.record(phone, 'disconnected')
    expect(activity.lastSeen('dev-1')).toBe(1001)
  })

  it('refuses a file that others can read', async () => {
    const dir = await scratchDir()
    const path = join(dir, 'activity.jsonl')
    await writeFile(path, '')
    await chmod(path, 0o644)
    await expect(open(dir)).rejects.toThrow('readable by group or others')
  })

  it('reports a write that fails and keeps going', async () => {
    const dir = await scratchDir()
    const { activity, logged } = await open(dir)
    await rm(dir, { recursive: true })
    expect(logged).toEqual([])
    await expect(activity.record(phone, 'clip.read')).resolves.toBeUndefined()
    expect(logged[0]).toContain('activity.failed')
    expect(activity.list()).toHaveLength(1)
  })
})

describe('sizeText', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [2048, '2.0 KB'],
    [5 * 1024 * 1024, '5.0 MB'],
  ])('writes %d as %s', (bytes, text) => {
    expect(sizeText(bytes)).toBe(text)
  })
})

describe('a phone that reconnects again and again', () => {
  it('writes one connected line for a burst and counts the rest in the next one', async () => {
    const dir = await scratchDir()
    let time = 1000
    const activity = await openActivity(join(dir, 'activity.jsonl'), {
      now: () => time,
      log: () => {},
    })
    for (let i = 0; i < 500; i++) {
      await activity.record(phone, 'connected')
      await activity.record(phone, 'disconnected')
      time += 10
    }
    expect(activity.list().map((entry) => entry.action)).toEqual(['disconnected', 'connected'])
    expect(activity.lastSeen('dev-1')).toBe(time - 10)
    time += 60_000
    await activity.record(phone, 'connected')
    expect(activity.list()[0]).toMatchObject({
      action: 'connected',
      detail: '499 more just before',
    })
  })

  it('does not let one device hide another, or hide other actions', async () => {
    const dir = await scratchDir()
    const { activity } = await open(dir)
    for (let i = 0; i < 20; i++) await activity.record(phone, 'connected')
    await activity.record(other, 'connected')
    await activity.record(phone, 'unlocked')
    expect(activity.list().map((entry) => `${entry.id} ${entry.action}`)).toEqual([
      'dev-1 unlocked',
      'dev-2 connected',
      'dev-1 connected',
    ])
  })
})
