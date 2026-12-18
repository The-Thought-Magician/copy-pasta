import {
  type Action,
  checkShot,
  type Desktop,
  DesktopError,
  type Geometry,
  MAX_JPEG,
} from './desktop.ts'
import type { Run } from './run.ts'
import {
  dragSteps,
  jpegSize,
  linuxLocked,
  MAX_WIDTH,
  pointOf,
  QUALITIES,
  TOOL_MS,
} from './unixshot.ts'

type WaylandDeps = {
  run: Run
  wait(ms: number): Promise<void>
  // Has YDOTOOL_SOCKET set when the daemon's socket is not in the default place.
  env: NodeJS.ProcessEnv
  uid: number
}

// The Linux key codes ydotool sends: a number for each key, then `:1` for down and `:0` for up.
const CODES: Record<string, number> = {
  esc: 1,
  backspace: 14,
  tab: 15,
  enter: 28,
  ctrl: 29,
  shift: 42,
  alt: 56,
  space: 57,
  home: 102,
  up: 103,
  pageup: 104,
  left: 105,
  right: 106,
  end: 107,
  down: 108,
  pagedown: 109,
  delete: 111,
  win: 125,
  q: 16,
  w: 17,
  e: 18,
  r: 19,
  t: 20,
  y: 21,
  u: 22,
  i: 23,
  o: 24,
  p: 25,
  a: 30,
  s: 31,
  d: 32,
  f: 33,
  g: 34,
  h: 35,
  j: 36,
  k: 37,
  l: 38,
  z: 44,
  x: 45,
  c: 46,
  v: 47,
  b: 48,
  n: 49,
  m: 50,
  '1': 2,
  '2': 3,
  '3': 4,
  '4': 5,
  '5': 6,
  '6': 7,
  '7': 8,
  '8': 9,
  '9': 10,
  '0': 11,
  f11: 87,
  f12: 88,
}

function code(name: string): number {
  const known = CODES[name]
  if (known !== undefined) return known
  return 58 + Number(name.slice(1))
}

const LEFT_CLICK = '0xC0'
const RIGHT_CLICK = '0xC1'
const LEFT_DOWN = '0x40'
const LEFT_UP = '0x80'
const DRAG_STEPS = 8

// A step is one ydotool call, or a pause in milliseconds.
export type Step = string[] | number

const moveTo = (x: number, y: number): string[] => [
  'mousemove',
  '--absolute',
  '-x',
  String(x),
  '-y',
  String(y),
]

export function waylandSteps(action: Action, geometry: Geometry | undefined): Step[] {
  switch (action.t) {
    case 'input.mouse': {
      const [x, y] = pointOf(action.x, action.y, geometry)
      if (action.action === 'move') return [moveTo(x, y)]
      const button = action.action === 'right' ? RIGHT_CLICK : LEFT_CLICK
      return [
        moveTo(x, y),
        ['click', ...(action.action === 'double' ? [button, button] : [button])],
      ]
    }
    case 'input.drag': {
      const from = pointOf(action.x, action.y, geometry)
      const to = pointOf(action.toX, action.toY, geometry)
      return [
        moveTo(...from),
        ['click', LEFT_DOWN],
        60,
        ...dragSteps(from, to, DRAG_STEPS).flatMap(([x, y]) => [moveTo(x, y), 15]),
        ['click', LEFT_UP],
      ]
    }
    case 'input.scroll': {
      const [x, y] = pointOf(action.x, action.y, geometry)
      return [moveTo(x, y), ['mousemove', '--wheel', '-x', '0', '-y', String(action.steps)]]
    }
    case 'input.text':
      return [['type', '--', action.text.replace(/\r/g, '')]]
    case 'input.keys': {
      const keys = [...action.mods, action.key].map(code)
      const down = keys.map((key) => `${key}:1`)
      const up = [...keys].reverse().map((key) => `${key}:0`)
      return [['key', ...down, ...up]]
    }
  }
}

// wlroots compositors (sway, Hyprland and others): `grim` for the picture and `ydotool` for input.
// GNOME and KDE do not allow either to a plain program, so they are not offered (see docs/setup.md).
export function createWaylandDesktop({ run, wait, env, uid }: WaylandDeps): Desktop {
  const opts = { env, timeoutMs: TOOL_MS }

  async function unlocked(): Promise<void> {
    if (await linuxLocked(run, uid, env)) throw new DesktopError('desktop_locked')
  }

  // Scale 1 gives the size in desktop points, which is also what ydotool moves in.
  async function grab(scale: number, quality: number) {
    const result = await run(
      'grim',
      ['-s', String(scale), '-t', 'jpeg', '-q', String(quality), '-'],
      { ...opts, binary: true, maxOutput: 8 * 1024 * 1024 },
    )
    const jpeg = Buffer.from(result.stdout, 'latin1')
    const size = jpegSize(jpeg)
    if (result.code !== 0 || !size) throw new DesktopError('failed')
    return { jpeg, ...size }
  }

  return {
    async capture() {
      await unlocked()
      const full = await grab(1, QUALITIES[0])
      const scale = Math.min(1, MAX_WIDTH / full.width)
      let shot = scale < 1 ? await grab(scale, QUALITIES[0]) : full
      for (const quality of QUALITIES.slice(1)) {
        if (shot.jpeg.length <= MAX_JPEG) break
        shot = await grab(scale, quality)
      }
      const { jpeg, width, height } = shot
      const { width: desktopWidth, height: desktopHeight } = full
      return checkShot({ width, height, left: 0, top: 0, desktopWidth, desktopHeight }, jpeg)
    },
    async act(action, geometry) {
      const steps = waylandSteps(action, geometry)
      await unlocked()
      for (const step of steps) {
        if (typeof step === 'number') {
          await wait(step)
          continue
        }
        const result = await run('ydotool', step, opts)
        if (result.code !== 0) throw new DesktopError('failed')
      }
    },
  }
}
