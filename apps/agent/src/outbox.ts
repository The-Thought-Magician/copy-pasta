import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { type FileSource, MAX_FILE_SIZE, randomId } from '@copy-pasta/protocol'

export async function openSource(
  path: string,
): Promise<{ source: FileSource; close(): Promise<void>; unchanged(): Promise<boolean> }> {
  const info = await stat(path)
  if (!info.isFile()) throw new Error('not a regular file')
  if (info.size > MAX_FILE_SIZE) throw new Error('file is larger than 100 MiB')
  const digest = createHash('sha256')
  for await (const piece of createReadStream(path)) digest.update(piece)
  const handle = await open(path, 'r')
  return {
    source: {
      id: randomId(),
      name: basename(path),
      size: info.size,
      sha256: new Uint8Array(digest.digest()),
      async read(offset, length) {
        const buffer = new Uint8Array(length)
        const { bytesRead } = await handle.read(buffer, 0, length, offset)
        return buffer.subarray(0, bytesRead)
      },
    },
    close: () => handle.close(),
    async unchanged() {
      const now = await stat(path).catch(() => undefined)
      return (
        now !== undefined &&
        now.ino === info.ino &&
        now.size === info.size &&
        now.mtimeMs === info.mtimeMs
      )
    },
  }
}
