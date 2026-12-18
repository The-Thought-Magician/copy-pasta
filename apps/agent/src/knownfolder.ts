import { stat } from 'node:fs/promises'
import { POWERSHELL } from './clipboard.ts'
import { guarded } from './pwsh.ts'
import type { Run } from './run.ts'

// `name` is a fixed shell folder name from this program, such as `Downloads`, never received text.
export function createFolderFinder(
  run: Run,
  name: string,
  prefixes: readonly string[] = ['/mnt/'],
): () => Promise<string> {
  const failed = `${name.toLowerCase()} folder lookup failed`
  const script = guarded([
    `[Console]::Out.WriteLine((New-Object -ComObject Shell.Application).NameSpace('shell:${name}').Self.Path)`,
  ])

  async function lookup(): Promise<string> {
    const shell = await run(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-Sta', '-Command', '-'],
      {
        input: script,
        cwd: '/mnt/c',
        timeoutMs: 20_000,
      },
    )
    const windows = shell.stdout.trim()
    if (shell.code !== 0 || !/^[A-Za-z]:\\/.test(windows)) throw new Error(failed)
    const converted = await run('/usr/bin/wslpath', ['-u', windows], { timeoutMs: 10_000 })
    const path = converted.stdout.trim()
    const folder = await stat(path).then(
      (info) => info.isDirectory(),
      () => false,
    )
    if (converted.code !== 0 || !prefixes.some((prefix) => path.startsWith(prefix)) || !folder) {
      throw new Error(failed)
    }
    return path
  }

  let found: Promise<string> | undefined
  return () => {
    found ??= lookup().catch((error: Error) => {
      found = undefined
      throw error
    })
    return found
  }
}
