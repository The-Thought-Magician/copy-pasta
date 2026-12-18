import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { POWERSHELL } from './clipboard.ts'
import { guarded } from './pwsh.ts'
import type { Run } from './run.ts'
import { WORKER_HASH, WORKER_SOURCE } from './worker-source.ts'

// Builds the Windows worker once, into the per-user folder %LOCALAPPDATA%\copy-pasta, and finds it again
// while its source is unchanged: the name carries a hash of the source. Nothing is written to the repository.
// The name is only a cache key. The source is written and compiled in a new private folder, the SHA-256 of the
// program that came out is kept in the agent's own config folder (not on the Windows drive), and the program is
// hashed again before every start. A program that does not match is deleted and built once more; if that fails
// too the caller falls back to PowerShell. A process of the same Windows user can still interfere (SECURITY.md).
const CSC = '/mnt/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe'
const WSLPATH = '/usr/bin/wslpath'
const FOLDER = 'copy-pasta'
const WINDOWS_PATH = /^[A-Za-z]:\\[^\r\n"<>|*?]+$/
const BUILD_MS = 120_000
const OLD = /^(worker-[0-9a-f]{12}(-new)?\.(exe|cs)|build-[0-9a-f]{16})$/
const RECORD = 'worker.sha256'
const LOCAL_APP_DATA = guarded([
  "[Console]::Out.WriteLine([Environment]::GetFolderPath('LocalApplicationData'))",
])

export type Files = {
  exists(path: string): Promise<boolean>
  // Makes the folder and any parents that are missing.
  mkdir(path: string): Promise<void>
  // Makes one folder that must not exist yet, so that nobody else could have prepared it.
  mkdirNew(path: string): Promise<void>
  write(path: string, text: string): Promise<void>
  // The text of a file, or undefined when there is none.
  read(path: string): Promise<string | undefined>
  // Writes a file that only this user can read, replacing any older one.
  secret(path: string, text: string): Promise<void>
  sha256(path: string): Promise<string>
  rename(from: string, to: string): Promise<void>
  list(path: string): Promise<string[]>
  // Removes a file or a folder with what is in it.
  remove(path: string): Promise<void>
}

export const nodeFiles: Files = {
  exists: (path) =>
    stat(path).then(
      () => true,
      () => false,
    ),
  mkdir: async (path) => void (await mkdir(path, { recursive: true })),
  mkdirNew: (path) => mkdir(path).then(() => undefined),
  write: (path, text) => writeFile(path, text, { encoding: 'utf8', flag: 'wx' }),
  read: (path) => readFile(path, 'utf8').catch(() => undefined),
  secret: async (path, text) => {
    await writeFile(path, text, { encoding: 'utf8', mode: 0o600 })
    await chmod(path, 0o600)
  },
  sha256: async (path) =>
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex'),
  rename,
  list: readdir,
  remove: (path) => rm(path, { force: true, recursive: true }),
}

type Deps = {
  run: Run
  files: Files
  // The agent's config folder in WSL, where the SHA-256 of the program is kept.
  config: string
  random?: () => string
  source?: string
  hash?: string
}

// Answers the path of the worker program as WSL sees it, or undefined when it cannot be had.
export function createInstaller({
  run,
  files,
  config,
  random = () => randomBytes(8).toString('hex'),
  source = WORKER_SOURCE,
  hash = WORKER_HASH,
}: Deps): () => Promise<string | undefined> {
  let folder: string | undefined
  const record = `${config}/${RECORD}`

  async function convert(flag: '-u' | '-w', path: string): Promise<string> {
    const result = await run(WSLPATH, [flag, path], { timeoutMs: 10_000 })
    const text = result.stdout.trim()
    if (result.code !== 0 || !text) throw new Error('no path')
    return text
  }

  async function where(): Promise<string> {
    if (folder) return folder
    const asked = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', '-'], {
      input: LOCAL_APP_DATA,
      cwd: '/mnt/c',
      timeoutMs: 30_000,
    })
    const local = asked.stdout.trim()
    if (asked.code !== 0 || !WINDOWS_PATH.test(local)) throw new Error('no profile folder')
    folder = `${await convert('-u', local)}/${FOLDER}`
    return folder
  }

  // True when the program is the one this agent built: same source, same SHA-256.
  async function trusted(exe: string): Promise<boolean> {
    return (await files.read(record)) === `${hash} ${await files.sha256(exe)}\n`
  }

  async function build(dir: string, exe: string): Promise<void> {
    await files.mkdir(dir)
    // A new folder with a random name: nobody can have prepared it, and the source cannot be swapped before it is compiled.
    const work = `${dir}/build-${random()}`
    await files.mkdirNew(work)
    try {
      const code = `${work}/worker.cs`
      const fresh = `${work}/worker.exe`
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
      if (!check.stdout.startsWith('self-test ok'))
        throw new Error('the worker failed its self-test')
      const sum = await files.sha256(fresh)
      await files.rename(fresh, exe)
      await files.mkdir(config)
      await files.secret(record, `${hash} ${sum}\n`)
    } finally {
      await files.remove(work)
    }
    for (const name of await files.list(dir)) {
      if (OLD.test(name) && name !== `worker-${hash}.exe`) await files.remove(`${dir}/${name}`)
    }
  }

  // Runs before every start of the worker, so a program swapped since the last start is caught.
  return async () => {
    try {
      const dir = await where()
      const exe = `${dir}/worker-${hash}.exe`
      if (await files.exists(exe)) {
        if (await trusted(exe)) return exe
        await files.remove(exe)
      }
      await build(dir, exe)
      return (await trusted(exe)) ? exe : undefined
    } catch {
      return undefined
    }
  }
}
