import { join } from 'node:path'
import { FEATURE_LIVE, FEATURE_MONITORS, type SystemInfo } from '@copy-pasta/protocol'
import { type Clipboard, createClipboard } from './clipboard.ts'
import { createWindowsDesktop, type Desktop } from './desktop.ts'
import { createDownloadsFinder } from './downloads.ts'
import { createFastDesktop } from './fastdesktop.ts'
import { createHelper, createHelperDesktop, createHelperState } from './helper.ts'
import { createUnixLinks, createWindowsLinks, type Links } from './links.ts'
import { createWindowsPaths, type Paths } from './paths.ts'
import { createPower, type Power } from './power.ts'
import type { Run } from './run.ts'
import { createUnixStatus, createWindowsStatus, type Status } from './status.ts'
import { defaultCommands, type Shell, type ShellCommand } from './terminals.ts'
import { realTimers } from './timers.ts'
import { createUnixClipboard } from './unixclip.ts'
import { createUnixDesktop } from './unixdesktop.ts'
import { createUnixDownloads } from './unixdownloads.ts'
import { createUnixPower } from './unixpower.ts'
import { createWorker, spawnWorker } from './worker.ts'
import { createInstaller, nodeFiles } from './workerexe.ts'

export type Os = SystemInfo['os']
type Commands = Partial<Record<Shell, ShellCommand>>

const FEATURES = ['status', 'link']
// Windows lists the desktop features always. Linux and macOS list them only when their tools are there.
const WINDOWS_FEATURES = [
  ...FEATURES,
  'screen',
  'input',
  'input.mods',
  'open.path',
  FEATURE_MONITORS,
  FEATURE_LIVE,
]

export const WSL_SYSTEM: SystemInfo = {
  os: 'wsl',
  power: ['shutdown', 'restart', 'sleep', 'hibernate', 'lock'],
  shells: ['zsh', 'powershell'],
}

// WSLg sets WAYLAND_DISPLAY too, so only the kernel tells WSL from a plain Linux desktop.
export function detectOs({ platform, release }: { platform: string; release: string }): Os {
  if (platform === 'linux') return /microsoft/i.test(release) ? 'wsl' : 'linux'
  if (platform === 'darwin') return 'darwin'
  throw new Error(`copy-pasta runs on Windows 11 with WSL2, Linux and macOS, not on ${platform}`)
}

// The wire value 'zsh' means the Unix shell: the login shell when it is zsh or bash, else whichever of the two exists.
// macOS tries zsh first, because it is the default there and launchd sets no $SHELL.
export function unixCommands(
  os: 'linux' | 'darwin',
  env: NodeJS.ProcessEnv,
  home: string,
  exists: (path: string) => boolean,
): Commands {
  const login = env.SHELL ?? ''
  const own = /^\/(.*\/)?(zsh|bash)$/.test(login) && exists(login)
  const fallbacks = os === 'darwin' ? ['/bin/zsh', '/bin/bash'] : ['/bin/bash', '/bin/zsh']
  const shell = own ? login : fallbacks.find(exists)
  return shell ? { zsh: { argv: [shell, '-l'], cwd: home } } : {}
}

// What the phone may ask for beyond the basics. See docs/protocol.md, "Features".
export type Laptop = {
  features: readonly string[]
  status: Status
  links: Links
  desktop?: Desktop
  paths?: Paths
  // The Windows helper: looks again at what it can do, and unlocks the screen. `features` follows the last refresh.
  refresh?: () => Promise<void>
  unlock?: () => Promise<void>
  // Whether the screen is locked, or undefined when the helper cannot say. Listed as `unlock.state`.
  locked?: () => Promise<boolean | undefined>
  // Ends what the laptop keeps running, such as the Windows worker. Called when the agent stops.
  close?: () => void
  // Why a feature is off, for `copypasta status`.
  notes?: () => string[]
}

export type System = {
  info: SystemInfo
  clipboard: Clipboard
  power: Power
  downloads: () => Promise<string>
  commands: Commands
  laptop: Laptop
}

export type SystemDeps = {
  run: Run
  wait(ms: number): Promise<void>
  env: NodeJS.ProcessEnv
  home: string
  uid: number
  exists(path: string): boolean
  // Where macOS keeps a picture for a moment. The system temporary folder when absent.
  tmp?: string | undefined
}

export function buildSystem(
  os: Os,
  { run, wait, env, home, uid, exists, tmp }: SystemDeps,
): System {
  if (os === 'wsl') {
    const helper = createHelper(run)
    const state = createHelperState(helper)
    // One worker for the screen and the input, started on the first request and ended after five idle minutes.
    const worker = createWorker({
      install: createInstaller({
        run,
        files: nodeFiles,
        config: join(home, '.config', 'copy-pasta'),
      }),
      spawn: spawnWorker,
      timers: realTimers,
    })
    return {
      info: WSL_SYSTEM,
      clipboard: createClipboard(run),
      power: createPower({ run, wait }),
      downloads: createDownloadsFinder(run),
      commands: defaultCommands(home),
      laptop: {
        get features() {
          return [...WINDOWS_FEATURES, ...state.features()]
        },
        status: createWindowsStatus(run),
        links: createWindowsLinks(run),
        desktop: createHelperDesktop(helper, createFastDesktop(worker, createWindowsDesktop(run))),
        close: () => worker.close(),
        paths: createWindowsPaths({ run, home }),
        refresh: state.refresh,
        unlock: state.unlock,
        locked: state.locked,
      },
    }
  }
  const commands = unixCommands(os, env, home, exists)
  const unix = createUnixDesktop({ os, run, wait, env, home, uid, exists, tmp })
  return {
    info: {
      os,
      power:
        os === 'linux'
          ? ['shutdown', 'restart', 'sleep', 'hibernate', 'lock']
          : ['shutdown', 'restart', 'sleep', 'lock'],
      shells: commands.zsh ? ['zsh'] : [],
    },
    clipboard: createUnixClipboard(run, os, env),
    power: createUnixPower(os, { run, wait, uid }),
    downloads: createUnixDownloads(os, { run, home, env }),
    commands,
    laptop: {
      get features() {
        return [...FEATURES, ...unix.features()]
      },
      status: createUnixStatus(os, { run, root: '/', now: Date.now }),
      links: createUnixLinks(os, run, env),
      desktop: unix.desktop,
      paths: unix.paths,
      refresh: unix.refresh,
      notes: unix.notes,
    },
  }
}
