import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { POWERSHELL } from './clipboard.ts'
import { guarded } from './pwsh.ts'
import type { Run } from './run.ts'
import { WORKER_HASH, WORKER_SOURCE } from './worker-source.ts'

// Builds the Windows worker once, into the per-user folder %LOCALAPPDATA%\copy-pasta, and finds it again
// while its source is unchanged: the name carries a hash of the source. Nothing is written to the repository.
const CSC = '/mnt/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe'
const WSLPATH = '/usr/bin/wslpath'
const FOLDER = 'copy-pasta'
const WINDOWS_PATH = /^[A-Za-z]:\\[^\r\n"<>|*?]+$/
const BUILD_MS = 120_000
const OLD = /^worker-[0-9a-f]{12}(-new)?\.(exe|cs)$/
const LOCAL_APP_DATA = guarded([
  "[Console]::Out.WriteLine([Environment]::GetFolderPath('LocalApplicationData'))",
])

export type Files = {
  exists(path: string): Promise<boolean>
  mkdir(path: string): Promise<void>
  write(path: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  list(path: string): Promise<string[]>
  remove(path: string): Promise<void>
}

export const nodeFiles: Files = {
  exists: (path) =>
    stat(path).then(
      () => true,
      () => false,
    ),
  mkdir: async (path) => void (await mkdir(path, { recursive: true })),
  write: (path, text) => writeFile(path, text, 'utf8'),
  rename,
  list: readdir,
  remove: (path) => rm(path, { force: true }),
}

type Deps = { run: Run; files: Files; source?: string; hash?: string }

// Answers the path of the worker program as WSL sees it, or undefined when it cannot be had.
export function createInstaller({
  run,
  files,
  source = WORKER_SOURCE,
  hash = WORKER_HASH,
}: Deps): () => Promise<string | undefined> {
  let found: string | undefined

  async function convert(flag: '-u' | '-w', path: string): Promise<string> {
    const result = await run(WSLPATH, [flag, path], { timeoutMs: 10_000 })
    const text = result.stdout.trim()
    if (result.code !== 0 || !text) throw new Error('no path')
    return text
  }

  async function build(): Promise<string> {
    const asked = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', '-'], {
      input: LOCAL_APP_DATA,
      cwd: '/mnt/c',
      timeoutMs: 30_000,
    })
    const local = asked.stdout.trim()
    if (asked.code !== 0 || !WINDOWS_PATH.test(local)) throw new Error('no profile folder')
    const dir = `${await convert('-u', local)}/${FOLDER}`
    const exe = `${dir}/worker-${hash}.exe`
    if (await files.exists(exe)) return exe
    await files.mkdir(dir)
    const code = `${dir}/worker-${hash}.cs`
    const fresh = `${dir}/worker-${hash}-new.exe`
    await files.write(code, source)
    const compiled = await run(
      CSC,
      [
        '/nologo',
        '/target:exe',
        '/optimize',
        `/out:${await convert('-w', fresh)}`,
        '/r:System.Drawing.dll',
        '/r:System.Web.Extensions.dll',
        await convert('-w', code),
      ],
      { cwd: '/mnt/c', timeoutMs: BUILD_MS },
    )
    if (compiled.code !== 0) throw new Error('the worker did not compile')
    const check = await run(fresh, ['--self-test'], { cwd: '/mnt/c', timeoutMs: 30_000 })
    if (!check.stdout.startsWith('self-test ok')) throw new Error('the worker failed its self-test')
    await files.rename(fresh, exe)
    for (const name of await files.list(dir)) {
      if (OLD.test(name) && name !== `worker-${hash}.exe`) await files.remove(`${dir}/${name}`)
    }
    return exe
  }

  return async () => {
    if (found) return found
    try {
      found = await build()
    } catch {
      return undefined
    }
    return found
  }
}
