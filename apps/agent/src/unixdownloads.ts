import { mkdir } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import type { Run } from './run.ts'

type DownloadsDeps = { run: Run; home: string; env: NodeJS.ProcessEnv }

export function createUnixDownloads(
  os: 'linux' | 'darwin',
  { run, home, env }: DownloadsDeps,
): () => Promise<string> {
  const fallback = join(home, 'Downloads')

  async function configured(): Promise<string> {
    const found = await run('xdg-user-dir', ['DOWNLOAD'], { env, timeoutMs: 10_000 }).catch(
      () => undefined,
    )
    const path = found?.code === 0 ? found.stdout.trim() : ''
    const clean = normalize(path)
    // xdg-user-dir prints the home folder when the user has not set a Downloads folder.
    const usable = isAbsolute(path) && clean === path.replace(/\/$/, '') && clean !== home
    return usable ? clean : fallback
  }

  return async () => {
    const folder = os === 'linux' ? await configured() : fallback
    await mkdir(folder, { recursive: true })
    return folder
  }
}
