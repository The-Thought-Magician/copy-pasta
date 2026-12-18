import { stat } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { PathError, type Paths, type Place } from './paths.ts'
import type { Run } from './run.ts'

type UnixPathDeps = { run: Run; os: 'linux' | 'darwin'; env: NodeJS.ProcessEnv; home: string }

const TIMEOUT_MS = 15_000
const FOLDERS = {
  documents: { xdg: 'DOCUMENTS', name: 'Documents' },
  downloads: { xdg: 'DOWNLOAD', name: 'Downloads' },
  desktop: { xdg: 'DESKTOP', name: 'Desktop' },
} as const

// `xdg-open` on Linux and `open` on macOS, with the path as the one argument. No shell.
// A path that begins with `/` cannot pass for an option.
export function createUnixPaths({ run, os, env, home }: UnixPathDeps): Paths {
  const opener = os === 'linux' ? 'xdg-open' : 'open'

  async function open(path: string): Promise<void> {
    const info = await stat(path).catch(() => undefined)
    if (!info) throw new PathError('not_found')
    // These programs start the app and return; a program that cannot start is a failure.
    const result = await run(opener, [path], { env, timeoutMs: TIMEOUT_MS }).catch(() => undefined)
    if (result?.code !== 0) throw new PathError('failed')
  }

  async function folder(place: Exclude<Place, 'home'>): Promise<string> {
    const { xdg, name } = FOLDERS[place]
    const fallback = join(home, name)
    if (os === 'darwin') return fallback
    const found = await run('xdg-user-dir', [xdg], { env, timeoutMs: 10_000 }).catch(
      () => undefined,
    )
    const path = found?.code === 0 ? found.stdout.trim() : ''
    // xdg-user-dir prints the home folder when the user has not set that folder.
    const usable = isAbsolute(path) && normalize(path) === path.replace(/\/$/, '') && path !== home
    return usable ? normalize(path) : fallback
  }

  return {
    open,
    place: async (place) => open(place === 'home' ? home : await folder(place)),
  }
}
