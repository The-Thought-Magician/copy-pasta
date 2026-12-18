import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type Action,
  checkShot,
  type Desktop,
  DesktopError,
  type Geometry,
  MAX_JPEG,
} from './desktop.ts'
import type { Run } from './run.ts'
import { dragSteps, pictureSize, pointOf, QUALITIES, TOOL_MS } from './unixshot.ts'

type MacDeps = { run: Run; tmp: string }

// Every script here is fixed text. Received values reach it only as arguments, each with one
// leading character that the script cuts off, so that no value can pass for an osascript option.
const arg = (value: string | number): string => `_${value}`

const LOCKED = [
  "ObjC.import('CoreGraphics'); ObjC.import('Foundation');",
  'function locked() {',
  '  var d = ObjC.deepUnwrap(ObjC.castRefToObject($.CGSessionCopyCurrentDictionary()));',
  '  return !!(d && d.CGSSessionScreenIsLocked);',
  '}',
].join(' ')

// Where the main display sits, in points: left, top, width, height.
export const BOUNDS_SCRIPT = `${LOCKED}
function run() {
  if (locked()) return 'locked';
  var b = $.CGDisplayBounds($.CGMainDisplayID());
  return [b.origin.x, b.origin.y, b.size.width, b.size.height].map(Math.round).join(' ');
}`

// Plays triples of numbers: a kind and two values. Kinds: 0 move, 1 left down, 2 left up, 3 right down,
// 4 right up, 5 left drag (these five take x and y), 6 scroll lines, 7 wait milliseconds, 8 click count.
export const INPUT_SCRIPT = `${LOCKED}
function run(argv) {
  if (locked()) return 'locked';
  var types = { 0: [5, 0], 1: [1, 0], 2: [2, 0], 3: [3, 1], 4: [4, 1], 5: [6, 0] };
  var count = 1;
  for (var i = 0; i + 2 < argv.length; i += 3) {
    var kind = Number(String(argv[i]).slice(1));
    var a = Number(String(argv[i + 1]).slice(1));
    var b = Number(String(argv[i + 2]).slice(1));
    if (types[kind]) {
      var e = $.CGEventCreateMouseEvent(null, types[kind][0], $.CGPointMake(a, b), types[kind][1]);
      $.CGEventSetIntegerValueField(e, 1, count);
      $.CGEventPost(0, e);
    } else if (kind === 6) {
      $.CGEventPost(0, $.CGEventCreateScrollWheelEvent(null, 1, 1, a));
    } else if (kind === 7) {
      $.NSThread.sleepForTimeInterval(a / 1000);
    } else if (kind === 8) {
      count = a;
    }
  }
  return 'ok';
}`

export const TEXT_SCRIPT = `${LOCKED}
function run(argv) {
  if (locked()) return 'locked';
  var events = Application('System Events');
  String(argv[0]).slice(1).split(/(\\r\\n|\\n|\\t)/).forEach(function (part) {
    if (part === '\\r\\n' || part === '\\n') events.keyCode(36);
    else if (part === '\\t') events.keyCode(48);
    else if (part !== '') events.keystroke(part);
  });
  return 'ok';
}`

export const KEYS_SCRIPT = `${LOCKED}
function run(argv) {
  if (locked()) return 'locked';
  var values = argv.map(function (value) { return String(value).slice(1); });
  Application('System Events').keyCode(Number(values[0]), {
    using: values.slice(1).map(function (name) { return name + ' down'; }),
  });
  return 'ok';
}`

const KEY_CODES: Record<string, number> = {
  enter: 36,
  esc: 53,
  tab: 48,
  space: 49,
  backspace: 51,
  delete: 117,
  up: 126,
  down: 125,
  left: 123,
  right: 124,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  win: 55,
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  o: 31,
  u: 32,
  i: 34,
  p: 35,
  l: 37,
  j: 38,
  k: 40,
  n: 45,
  m: 46,
  '1': 18,
  '2': 19,
  '3': 20,
  '4': 21,
  '5': 23,
  '6': 22,
  '7': 26,
  '8': 28,
  '9': 25,
  '0': 29,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
}
const MODIFIER_NAMES: Record<string, string> = {
  ctrl: 'control',
  alt: 'option',
  shift: 'shift',
  win: 'command',
}

const MOVE = 0
const LEFT_DOWN = 1
const LEFT_UP = 2
const RIGHT_DOWN = 3
const RIGHT_UP = 4
const LEFT_DRAG = 5
const SCROLL = 6
const WAIT = 7
const CLICKS = 8
const LINES_PER_STEP = 3
const DRAG_STEPS = 8

// The arguments of the input script for one action. Text and keys have their own scripts.
export function macCall(
  action: Action,
  geometry: Geometry | undefined,
): { script: string; args: string[] } {
  const play = (ops: number[]) => ({ script: INPUT_SCRIPT, args: ops.map(arg) })
  switch (action.t) {
    case 'input.mouse': {
      const [x, y] = pointOf(action.x, action.y, geometry)
      if (action.action === 'move') return play([MOVE, x, y])
      const [down, up] = action.action === 'right' ? [RIGHT_DOWN, RIGHT_UP] : [LEFT_DOWN, LEFT_UP]
      const click = (count: number) => [CLICKS, count, 0, down, x, y, up, x, y]
      return play([MOVE, x, y, ...click(1), ...(action.action === 'double' ? click(2) : [])])
    }
    case 'input.drag': {
      const from = pointOf(action.x, action.y, geometry)
      const to = pointOf(action.toX, action.toY, geometry)
      const steps = dragSteps(from, to, DRAG_STEPS).flatMap(([x, y]) => [
        LEFT_DRAG,
        x,
        y,
        WAIT,
        15,
        0,
      ])
      return play([
        MOVE,
        ...from,
        CLICKS,
        1,
        0,
        LEFT_DOWN,
        ...from,
        WAIT,
        60,
        0,
        ...steps,
        LEFT_UP,
        ...to,
      ])
    }
    case 'input.scroll': {
      const [x, y] = pointOf(action.x, action.y, geometry)
      return play([MOVE, x, y, SCROLL, action.steps * LINES_PER_STEP, 0])
    }
    case 'input.text':
      return { script: TEXT_SCRIPT, args: [arg(action.text)] }
    case 'input.keys': {
      const mods = action.mods.map((mod) => MODIFIER_NAMES[mod] as string)
      return {
        script: KEYS_SCRIPT,
        args: [arg(KEY_CODES[action.key] as number), ...mods.map(arg)],
      }
    }
  }
}

// macOS: `screencapture` for the picture, `sips` to scale it, and osascript (JXA) for the pointer and keys.
// The first use asks for Screen Recording and Accessibility permission for the program that runs the agent.
export function createMacDesktop({ run, tmp }: MacDeps): Desktop {
  const opts = { timeoutMs: TOOL_MS }
  const osascript = (script: string, args: string[]) =>
    run('osascript', ['-l', 'JavaScript', '-e', script, ...args], opts)

  async function resize(
    file: string,
    out: string,
    quality: number,
    to: { width: number; height: number },
  ) {
    const args = ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality)]
    const result = await run(
      'sips',
      [...args, '--resampleHeightWidth', String(to.height), String(to.width), file, '--out', out],
      opts,
    )
    if (result.code !== 0) throw new DesktopError('failed')
    return readFile(out)
  }

  return {
    async capture() {
      const found = await osascript(BOUNDS_SCRIPT, [])
      const text = found.stdout.trim()
      if (found.code === 0 && text === 'locked') throw new DesktopError('desktop_locked')
      const bounds = /^(-?\d{1,6}) (-?\d{1,6}) (\d{1,6}) (\d{1,6})$/.exec(text)
      if (found.code !== 0 || !bounds) throw new DesktopError('failed')
      const [left, top, desktopWidth, desktopHeight] = bounds.slice(1).map(Number) as [
        number,
        number,
        number,
        number,
      ]
      const dir = await mkdtemp(join(tmp, 'cp-'))
      try {
        const file = join(dir, 'screen.jpg')
        const taken = await run('screencapture', ['-x', '-m', '-t', 'jpg', file], opts)
        if (taken.code !== 0) throw new DesktopError('failed')
        const info = await run('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file], opts)
        const pixels = /pixelWidth: (\d{1,6})\s+pixelHeight: (\d{1,6})/.exec(info.stdout)
        if (info.code !== 0 || !pixels) throw new DesktopError('failed')
        const picture = pictureSize(Number(pixels[1]), Number(pixels[2]))
        let jpeg = Buffer.alloc(0)
        for (const quality of QUALITIES) {
          jpeg = await resize(file, join(dir, 'small.jpg'), quality, picture)
          if (jpeg.length <= MAX_JPEG) break
        }
        return checkShot({ ...picture, left, top, desktopWidth, desktopHeight }, jpeg)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
    async act(action, geometry) {
      const { script, args } = macCall(action, geometry)
      const result = await osascript(script, args)
      const state = result.stdout.trim()
      if (result.code !== 0) throw new DesktopError('failed')
      if (state === 'locked') throw new DesktopError('desktop_locked')
      if (state !== 'ok') throw new DesktopError('failed')
    },
  }
}
