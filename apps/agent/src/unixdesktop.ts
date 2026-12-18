import { tmpdir } from 'node:os'
import { type Desktop, DesktopError } from './desktop.ts'
import { createMacDesktop } from './macdesktop.ts'
import type { Paths } from './paths.ts'
import type { Run } from './run.ts'
import { createUnixPaths } from './unixpaths.ts'
import { onPath, serial } from './unixshot.ts'
import { createWaylandDesktop } from './waylanddesktop.ts'
import { createX11Desktop } from './x11desktop.ts'

export type UnixDesktopDeps = {
  os: 'linux' | 'darwin'
  run: Run
  wait(ms: number): Promise<void>
  env: NodeJS.ProcessEnv
  home: string
  uid: number
  exists(path: string): boolean
  tmp?: string | undefined
}

export type UnixDesktop = {
  desktop: Desktop
  paths: Paths
  // `screen`, `input` and `open.path`, for what the tools allow right now.
  features(): string[]
  // Why a feature is off, in plain words, for `copypasta status`.
  notes(): string[]
  // Looks at the tools and the session again.
  refresh(): Promise<void>
}

type Found = { desktop?: Desktop; input: boolean; open: boolean; notes: string[] }

// GNOME and KDE on Wayland answer a plain program's screenshot and input requests with a refusal.
const GUARDED_WAYLAND = /gnome|kde|plasma/i

// The screen, input and open.path features of Linux (X11 or wlroots Wayland) and macOS. All experimental,
// and listed only when the tools they need are on the PATH. See docs/setup.md.
export function createUnixDesktop(deps: UnixDesktopDeps): UnixDesktop {
  const { os, run, wait, env, home, uid, exists, tmp = tmpdir() } = deps
  const has = (tool: string) => onPath(tool, env, exists)
  const missing = (tools: string[]) => tools.filter((tool) => !has(tool))

  function detect(): Found {
    if (os === 'darwin') {
      const gone = missing(['osascript', 'screencapture', 'sips'])
      const desktop = gone.length === 0 ? createMacDesktop({ run, tmp }) : undefined
      const notes = desktop ? [] : [`screen and input are off: ${gone.join(', ')} not found`]
      return { ...(desktop ? { desktop } : {}), input: true, open: has('open'), notes }
    }
    const open = has('xdg-open') && Boolean(env.DISPLAY || env.WAYLAND_DISPLAY)
    if (env.WAYLAND_DISPLAY) {
      if (GUARDED_WAYLAND.test(env.XDG_CURRENT_DESKTOP ?? '')) {
        const note =
          'screen and input are off: GNOME and KDE on Wayland block them for a plain program, and this build does not use portals'
        return { input: false, open, notes: [note] }
      }
      if (!has('grim')) {
        return { input: false, open, notes: ['screen and input are off: grim not found'] }
      }
      const socket = ydotoolSocket()
      const typing = has('ydotool') && socket !== undefined
      const notes = typing
        ? []
        : ['input is off: ydotool is missing or its daemon (ydotoold) is not running']
      const ydotoolEnv = { ...env, YDOTOOL_SOCKET: socket }
      return {
        desktop: createWaylandDesktop({ run, wait, env: ydotoolEnv, uid }),
        input: typing,
        open,
        notes,
      }
    }
    if (env.DISPLAY) {
      const gone = missing(['xdotool', 'import'])
      if (gone.length > 0) {
        return {
          input: false,
          open,
          notes: [`screen and input are off: ${gone.join(', ')} not found`],
        }
      }
      return { desktop: createX11Desktop({ run, env, uid }), input: true, open, notes: [] }
    }
    return {
      input: false,
      open,
      notes: [
        'screen and input are off: no graphical session (DISPLAY or WAYLAND_DISPLAY) in the program environment',
      ],
    }
  }

  function ydotoolSocket(): string | undefined {
    const candidates = [
      env.YDOTOOL_SOCKET,
      env.XDG_RUNTIME_DIR ? `${env.XDG_RUNTIME_DIR}/.ydotool_socket` : undefined,
      '/tmp/.ydotool_socket',
    ]
    return candidates.find((path) => path !== undefined && path !== '' && exists(path))
  }

  let found = detect()
  const alone = serial()

  function current(): Desktop {
    if (!found.desktop) throw new DesktopError('no_desktop')
    return found.desktop
  }

  const paths = createUnixPaths({ run, os, env, home })

  return {
    desktop: {
      capture: () => alone(() => current().capture()),
      act: (action, geometry) => alone(() => current().act(action, geometry)),
    },
    paths,
    features: () => [
      ...(found.desktop ? ['screen'] : []),
      ...(found.desktop && found.input ? ['input'] : []),
      ...(found.open ? ['open.path'] : []),
    ],
    notes: () => found.notes,
    async refresh() {
      found = detect()
    },
  }
}
