import { POWERSHELL } from './clipboard.ts'
import type { Run } from './run.ts'

const SYSTEM32 = '/mnt/c/Windows/System32'
const FLUSH_MS = 500
const TIMEOUT_MS = 20_000

const SLEEP_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `Add-Type -Namespace Native -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);'`,
  '[void][Native.Win]::SendMessage([IntPtr]0xffff, 0x0112, [IntPtr]0xF170, [IntPtr]2)',
  '',
].join('\n')

type Command = { file: string; args: string[]; input?: string | undefined }

const COMMANDS = new Map<string, Command>(
  Object.entries({
    shutdown: { file: `${SYSTEM32}/shutdown.exe`, args: ['/s', '/t', '5'] },
    restart: { file: `${SYSTEM32}/shutdown.exe`, args: ['/r', '/t', '5'] },
    hibernate: { file: `${SYSTEM32}/shutdown.exe`, args: ['/h'] },
    lock: { file: `${SYSTEM32}/rundll32.exe`, args: ['user32.dll,LockWorkStation'] },
    sleep: {
      file: POWERSHELL,
      args: ['-NoProfile', '-NonInteractive', '-Command', '-'],
      input: SLEEP_SCRIPT,
    },
  }),
)

export type Power = { perform(action: string): Promise<void> }

type PowerDeps = { run: Run; wait(ms: number): Promise<void> }

export function createPower({ run, wait }: PowerDeps): Power {
  return {
    async perform(action) {
      const command = COMMANDS.get(action)
      if (!command) throw new Error('unknown power action')
      const { file, args, input } = command
      await wait(FLUSH_MS)
      const result = await run(file, args, { cwd: '/mnt/c', input, timeoutMs: TIMEOUT_MS })
      if (result.code !== 0) throw new Error(`power ${action} failed`)
    },
  }
}
