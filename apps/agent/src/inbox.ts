import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { type FileHandle, lstat, open, readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { type FileOffer, FileReceiver, type FileSink } from '@copy-pasta/protocol'
import { errorCode, type Logger } from './log.ts'
import { every, type Timers } from './timers.ts'
import { sanitizeName, withSuffix } from './winname.ts'

const KEEP_MS = 60 * 60_000
const SWEEP_MS = 10 * 60_000
const MAX_SUFFIX = 100
const OURS = /\.cp-[A-Za-z0-9_-]{12}\.part$/

export function safeJoin(dir: string, name: string): string {
  const full = resolve(dir, name)
  if (dirname(full) !== resolve(dir) || basename(full) !== name) {
    throw new Error('name escapes the folder')
  }
  return full
}

export type Incoming = {
  receiver: FileReceiver
  finish(): Promise<string>
  release(): Promise<void>
  discard(): Promise<void>
}

export type Inbox = {
  open(offer: FileOffer): Promise<Incoming>
  sweep(): Promise<number>
  start(): () => void
}

type InboxDeps = { downloads(): Promise<string>; timers: Timers; log: Logger }

export function createInbox({ downloads, timers, log }: InboxDeps): Inbox {
  async function heldBytes(part: string, size: number): Promise<number> {
    const info = await lstat(part).catch(() => undefined)
    if (!info) return 0
    if (!info.isFile() || info.size > size || timers.now() - info.mtimeMs > KEEP_MS) {
      await rm(part, { force: true })
      return 0
    }
    return info.size
  }

  async function sweep(): Promise<number> {
    const dir = await downloads()
    let removed = 0
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !OURS.test(entry.name)) continue
      const path = join(dir, entry.name)
      if (timers.now() - (await lstat(path)).mtimeMs > KEEP_MS) {
        await rm(path, { force: true })
        removed += 1
      }
    }
    return removed
  }

  function sweepLogged(): void {
    sweep().catch((error: unknown) => log('inbox.sweep_failed', { code: errorCode(error) }))
  }

  return {
    sweep,
    start() {
      sweepLogged()
      return every(timers, SWEEP_MS, sweepLogged)
    },
    async open(offer) {
      const dir = await downloads()
      const clean = sanitizeName(offer.name)
      const tag = createHash('sha256')
        .update(`${offer.id}\n${offer.size}\n${offer.sha256}`)
        .digest('base64url')
        .slice(0, 12)
      const part = safeJoin(dir, `${clean}.cp-${tag}.part`)
      const held = await heldBytes(part, offer.size)
      let handle: FileHandle | undefined

      async function ensure(): Promise<FileHandle> {
        handle ??= await open(part, 'a', 0o600)
        return handle
      }

      async function close(): Promise<void> {
        await handle?.close()
        handle = undefined
      }

      const sink: FileSink = {
        async write(_offset, data) {
          await (await ensure()).writeFile(data)
        },
        async hash() {
          await ensure()
          await close()
          const digest = createHash('sha256')
          for await (const piece of createReadStream(part)) digest.update(piece)
          return new Uint8Array(digest.digest())
        },
      }

      return {
        receiver: new FileReceiver(sink, {
          id: offer.id,
          size: offer.size,
          sha256: Buffer.from(offer.sha256, 'base64url'),
          held,
        }),
        release: close,
        async discard() {
          await close()
          await rm(part, { force: true })
        },
        async finish() {
          await close()
          for (let n = 0; n <= MAX_SUFFIX; n++) {
            const name = n === 0 ? clean : withSuffix(clean, n)
            const target = safeJoin(dir, name)
            const claimed = await open(target, 'wx', 0o600).then(
              (placeholder) => placeholder.close().then(() => true),
              (error: NodeJS.ErrnoException) => {
                if (error.code === 'EEXIST') return false
                throw error
              },
            )
            if (!claimed) continue
            try {
              await rename(part, target)
            } catch (error) {
              await rm(target, { force: true })
              throw error
            }
            return name
          }
          throw new Error('no free name')
        },
      }
    },
  }
}
