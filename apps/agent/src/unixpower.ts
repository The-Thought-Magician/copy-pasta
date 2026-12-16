import type { Power } from './power.ts'
import type { Run } from './run.ts'

const FLUSH_MS = 500
const TIMEOUT_MS = 20_000

type Command = { file: string; args: string[] }

const systemctl = (verb: string): Command => ({ file: 'systemctl', args: [verb] })
const pmset = (verb: string): Command => ({ file: 'pmset', args: [verb] })
const system = (verb: string): Command => ({
  file: 'osascript',
  args: ['-e', `tell application "System Events" to ${verb}`],
})

const LINUX = new Map<string, Command>([
  ['shutdown', systemctl('poweroff')],
  ['restart', systemctl('reboot')],
  ['sleep', systemctl('suspend')],
  ['hibernate', systemctl('hibernate')],
])

// macOS has no separate hibernate command, and no public call locks the screen at once:
// putting the display to sleep locks it when System Settings asks for the password straight away.
const MACOS = new Map<string, Command>([
  ['shutdown', system('shut down')],
  ['restart', system('restart')],
  ['sleep', pmset('sleepnow')],
  ['lock', pmset('displaysleepnow')],
])

const ACTIONS = new Set(['shutdown', 'restart', 'sleep', 'hibernate', 'lock'])

type UnixPowerDeps = { run: Run; wait(ms: number): Promise<void>; uid: number }

export function createUnixPower(os: 'linux' | 'darwin', { run, wait, uid }: UnixPowerDeps): Power {
  const commands = os === 'linux' ? LINUX : MACOS

  // A systemd user service belongs to no login session, so `lock-session` alone has nothing to lock.
  // The user's own graphical session is the one logind reports as their Display.
  async function lockLinux(): Promise<{ code: number }> {
    const found = await run(
      'loginctl',
      ['show-user', String(uid), '--property=Display', '--value'],
      {
        timeoutMs: TIMEOUT_MS,
      },
    )
    const session = found.stdout.trim()
    if (found.code !== 0 || !/^[A-Za-z0-9]+$/.test(session)) {
      throw Object.assign(new Error('no graphical session to lock'), { code: 'NO_SESSION' })
    }
    return run('loginctl', ['lock-session', session], { timeoutMs: TIMEOUT_MS })
  }

  return {
    async perform(action) {
      if (!ACTIONS.has(action)) throw new Error('unknown power action')
      const command = commands.get(action)
      const locking = os === 'linux' && action === 'lock'
      if (!command && !locking) throw new Error('power action not available here')
      await wait(FLUSH_MS)
      const result = await (command
        ? run(command.file, command.args, { timeoutMs: TIMEOUT_MS })
        : lockLinux())
      if (result.code !== 0) throw new Error(`power ${action} failed`)
    },
  }
}
