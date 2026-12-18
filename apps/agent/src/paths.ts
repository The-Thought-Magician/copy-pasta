import { stat } from 'node:fs/promises'
import type { PhoneMessage } from '@copy-pasta/protocol'
import { createFolderFinder } from './knownfolder.ts'
import type { Run } from './run.ts'

export type Place = Extract<PhoneMessage, { t: 'open.place' }>['place']
export type Paths = {
  open(path: string): Promise<void>
  place(place: Place): Promise<void>
}

export type PathCode = 'not_found' | 'failed'
export class PathError extends Error {
  readonly code: PathCode

  constructor(code: PathCode) {
    super(
      code === 'not_found' ? 'There is nothing at that path.' : 'The laptop could not open that.',
    )
    this.code = code
  }
}

const SYSTEM32 = '/mnt/c/Windows/System32'
const EXPLORER = '/mnt/c/Windows/explorer.exe'
const WSLPATH = '/usr/bin/wslpath'
const TIMEOUT_MS = 15_000
const FOLDERS = { documents: 'Personal', downloads: 'Downloads', desktop: 'Desktop' } as const

type PathDeps = { run: Run; home: string; prefixes?: readonly string[] }

// `path` passed the protocol check: a drive path or an absolute Linux path, as one string.
// Nothing here goes through a shell. Explorer and rundll32 get the Windows form as a single argument,
// and `cmd /c start` is avoided because it would read `&` in a name as a second command.
export function createWindowsPaths({ run, home, prefixes }: PathDeps): Paths {
  const opts = { cwd: '/mnt/c', timeoutMs: TIMEOUT_MS }
  const finders = Object.fromEntries(
    Object.entries(FOLDERS).map(([place, name]) => [
      place,
      createFolderFinder(run, name, prefixes),
    ]),
  ) as Record<keyof typeof FOLDERS, () => Promise<string>>

  async function convert(flag: '-u' | '-w', path: string): Promise<string> {
    const result = await run(WSLPATH, [flag, path], { timeoutMs: TIMEOUT_MS })
    const text = result.stdout.trim()
    if (result.code !== 0 || text === '') throw new PathError('failed')
    return text
  }

  async function open(path: string): Promise<void> {
    const linux = /^[A-Za-z]:/.test(path) ? await convert('-u', path) : path
    const info = await stat(linux).catch(() => undefined)
    if (!info) throw new PathError('not_found')
    const windows = await convert('-w', linux)
    // Windows file names cannot hold these, and a quote would break out of the argument.
    const plain = /^(?:[A-Za-z]:\\|\\\\)/.test(windows) && !/["<>|*?]/.test(windows)
    if (!plain || [...windows].some((char) => char.charCodeAt(0) < 32))
      throw new PathError('failed')
    if (info.isDirectory()) {
      // Explorer exits with 1 even when it worked, so only a program that cannot start is a failure.
      await run(EXPLORER, [windows], opts)
      return
    }
    const result = await run(
      `${SYSTEM32}/rundll32.exe`,
      ['url.dll,FileProtocolHandler', windows],
      opts,
    )
    if (result.code !== 0) throw new PathError('failed')
  }

  return {
    open,
    async place(place) {
      let folder: string
      try {
        folder = place === 'home' ? home : await finders[place]()
      } catch {
        throw new PathError('failed')
      }
      await open(folder)
    },
  }
}
