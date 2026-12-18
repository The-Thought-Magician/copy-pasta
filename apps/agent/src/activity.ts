import { appendFile } from 'node:fs/promises'
import { ACTIONS, MAX_ACTIVITY, MAX_DETAIL } from '@copy-pasta/protocol'
import { z } from 'zod'
import { errorCode, type Logger } from './log.ts'
import { readSecretFile, writeFileAtomic } from './store.ts'

// The log keeps the newest KEEP entries. The file may grow by SLACK lines before it is rewritten.
export const KEEP = 1000
const SLACK = 100
const NAME = 64
// Connect and disconnect lines of one device and kind are written once a minute; the rest are counted.
const REPEAT_MS = 60_000
// Only these show that a phone was there; the others may be written by the laptop.
const SEEN = new Set<string>([ACTIONS.connected, ACTIONS.disconnected])

const lineSchema = z.strictObject({
  at: z.number().int().min(0),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  name: z.string().max(NAME),
  action: z.string().regex(/^[a-z][a-z0-9.-]{0,31}$/),
  detail: z.string().max(MAX_DETAIL),
})

export type Entry = z.infer<typeof lineSchema>

export type Activity = {
  // Resolves when the line is on disk. It never rejects: a log that cannot be written must not stop the laptop from working.
  record(device: { id: string; name: string }, action: string, detail?: string): Promise<void>
  // Newest first.
  list(device?: string, limit?: number): Entry[]
  lastSeen(id: string): number | undefined
}

type ActivityDeps = { now(): number; log: Logger }

// Never put contents here: no typed text, clipboard text, file contents, names of files, links beyond the host, or screen data.
export async function openActivity(path: string, { now, log }: ActivityDeps): Promise<Activity> {
  const text = (await readSecretFile(path)) ?? ''
  const lines = text.split('\n').filter((line) => line !== '')
  let entries = lines.flatMap((line): Entry[] => {
    try {
      const parsed = lineSchema.safeParse(JSON.parse(line))
      return parsed.success ? [parsed.data] : []
    } catch {
      return []
    }
  })
  entries = entries.slice(-KEEP)
  const seen = new Map<string, number>()
  for (const entry of entries) if (SEEN.has(entry.action)) seen.set(entry.id, entry.at)
  let onDisk = lines.length
  const repeats = new Map<string, { at: number; skipped: number }>()
  let tail: Promise<unknown> = Promise.resolve()

  // What is written or waiting to be written, in order; `entries` may be ahead of it while writes queue.
  let disk = [...entries]
  const dump = () => disk.map((entry) => `${JSON.stringify(entry)}\n`).join('')

  async function write(entry: Entry): Promise<void> {
    disk.push(entry)
    if (onDisk >= KEEP + SLACK) {
      disk = disk.slice(-KEEP)
      await writeFileAtomic(path, dump())
      onDisk = disk.length
    } else {
      await appendFile(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
      onDisk += 1
    }
  }

  // A line cut short by a crash, or more lines than we keep, is cleaned up at the start.
  if (
    text !== '' &&
    (!text.endsWith('\n') || lines.length > KEEP || entries.length < lines.length)
  ) {
    await writeFileAtomic(path, dump())
    onDisk = disk.length
  }

  return {
    record(device, action, detail = '') {
      const at = now()
      if (SEEN.has(action)) {
        const key = `${device.id} ${action}`
        const last = repeats.get(key)
        if (last && at - last.at < REPEAT_MS) {
          last.skipped += 1
          seen.set(device.id, at)
          return Promise.resolve()
        }
        repeats.set(key, { at, skipped: 0 })
        if (last?.skipped) detail = `${last.skipped} more just before`
      }
      const entry: Entry = {
        at,
        id: device.id,
        name: device.name.slice(0, NAME),
        action,
        detail: detail.slice(0, MAX_DETAIL),
      }
      entries.push(entry)
      if (entries.length > KEEP) entries = entries.slice(-KEEP)
      if (SEEN.has(action)) seen.set(entry.id, entry.at)
      const done = tail.then(() => write(entry))
      tail = done.catch((error: unknown) => log('activity.failed', { code: errorCode(error) }))
      return tail.then(() => undefined)
    },
    list(device, limit = MAX_ACTIVITY) {
      return entries
        .filter((entry) => device === undefined || entry.id === device)
        .slice(-limit)
        .reverse()
    },
    lastSeen: (id) => seen.get(id),
  }
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
