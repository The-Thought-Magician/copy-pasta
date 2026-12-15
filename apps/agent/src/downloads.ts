import { stat } from 'node:fs/promises'
import { POWERSHELL } from './clipboard.ts'
import type { Run } from './run.ts'

const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::Out.WriteLine((New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path)",
  '',
].join('\n')

const FAILED = 'downloads folder lookup failed'

export function createDownloadsFinder(
  run: Run,
  prefixes: readonly string[] = ['/mnt/'],
): () => Promise<string> {
  async function lookup(): Promise<string> {
    const shell = await run(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-Sta', '-Command', '-'],
      {
        input: SCRIPT,
        cwd: '/mnt/c',
        timeoutMs: 20_000,
      },
    )
    const windows = shell.stdout.trim()
    if (shell.code !== 0 || !/^[A-Za-z]:\\/.test(windows)) throw new Error(FAILED)
    const converted = await run('/usr/bin/wslpath', ['-u', windows], { timeoutMs: 10_000 })
    const path = converted.stdout.trim()
    const folder = await stat(path).then(
      (info) => info.isDirectory(),
      () => false,
    )
    if (converted.code !== 0 || !prefixes.some((prefix) => path.startsWith(prefix)) || !folder) {
      throw new Error(FAILED)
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
