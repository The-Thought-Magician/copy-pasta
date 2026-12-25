import { createHash } from 'node:crypto'
import type { PhoneMessage } from '@copy-pasta/protocol'
import { POWERSHELL } from './clipboard.ts'
import { DESKTOP_CHECK } from './native.ts'
import { guarded } from './pwsh.ts'
import type { Run } from './run.ts'

// What the phone sees of the desktop, and what it may do there. See docs/protocol.md, "Features".
export type Area = { left: number; top: number; width: number; height: number }
export type Geometry = {
  // The size of the picture in pixels, and where the virtual desktop sits.
  width: number
  height: number
  left: number
  top: number
  desktopWidth: number
  desktopHeight: number
  // The part of the virtual desktop the picture shows. Without it the picture shows all of it.
  // It never goes to the phone: the phone only needs the size of the picture.
  area?: Area
}
export type Shot = Geometry & { jpeg: Buffer }
export type Monitor = Area & { id: number; primary: boolean; dpi: number }
// How a live frame is taken: the monitor (undefined for all), the hash of the last frame sent, and how small to make it.
export type Look = {
  monitor?: number | undefined
  since?: string | undefined
  quality: number
  maxWidth: number
}
export type Frame = (Shot & { hash: string }) | { same: true; hash: string }
export type Action = Extract<
  PhoneMessage,
  { t: 'input.mouse' | 'input.drag' | 'input.scroll' | 'input.text' | 'input.keys' }
>
// A click with keys held. Only the Windows desktop can do it, and it lists "input.mods" when it can.
export type Click = Extract<PhoneMessage, { t: 'input.click' }>
export type Desktop = {
  // `monitor` counts from 1 as `monitors()` numbers them; without it the picture shows the whole desktop.
  capture(monitor?: number): Promise<Shot>
  act(action: Action, geometry: Geometry | undefined): Promise<void>
  click?(click: Click, geometry: Geometry | undefined): Promise<void>
  // Only a desktop that has them lists the features `screen.monitors` and `screen.live`.
  monitors?(): Promise<Monitor[]>
  watch?(look: Look): Promise<Frame>
}

// The Windows desktop, with its three layers, can always click with keys held.
// `front` says whether the foreground window is a Linux program drawn by WSLg; only the worker can tell.
export type WindowsDesktop = Desktop & {
  click: NonNullable<Desktop['click']>
  front?(): Promise<boolean>
}

export type DesktopCode =
  | 'desktop_locked'
  | 'no_desktop'
  | 'input_blocked'
  | 'no_screen'
  | 'out_of_range'
  | 'no_monitor'
  | 'failed'
  | 'unlock_failed'
  | 'uac_prompt'
  | 'no_pin'
  | 'no_helper'

const MESSAGES: Record<DesktopCode, string> = {
  desktop_locked:
    'The laptop is locked or showing a Windows security prompt. Unlock it at the laptop first.',
  no_desktop: 'The laptop has no desktop to use right now.',
  input_blocked:
    'Windows blocked the input. It does not allow this on the lock screen, on a User Account Control prompt or on Ctrl+Alt+Del. Use the laptop for those.',
  no_screen: 'Refresh the screen first, then try again.',
  out_of_range: 'That point is outside the screen picture. Refresh the screen and try again.',
  no_monitor: 'That monitor is not there any more. Pick another one.',
  failed: 'The laptop could not do that.',
  unlock_failed:
    'The laptop did not unlock. The PIN may be wrong, or the lock screen wants something else. Use the laptop.',
  uac_prompt:
    'A Windows security prompt is showing, not the lock screen. Answer it on the screen, or use the laptop.',
  no_pin: 'No PIN is stored for unlocking. Run "copypasta helper set-pin" on the laptop.',
  no_helper: 'The Windows helper is not running.',
}

export class DesktopError extends Error {
  readonly code: DesktopCode

  constructor(code: DesktopCode) {
    super(MESSAGES[code])
    this.code = code
  }
}

const ARGS = ['-NoProfile', '-NonInteractive', '-Command', '-']
const CAPTURE_MS = 30_000
const INPUT_MS = 30_000
export const MAX_JPEG = 700_000

// The quality steps down until the picture fits in what `run` keeps of the output.
const ENCODE = [
  '$p = New-Object System.Drawing.Imaging.EncoderParameters(1)',
  '$p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [int64]$q)',
  '$m = New-Object System.IO.MemoryStream',
  '$small.Save($m, $codec, $p)',
  '$bytes = $m.ToArray()',
  '$m.Dispose()',
].join('; ')

const CAPTURE_SCRIPT = guarded([
  'Add-Type -AssemblyName System.Drawing',
  ...DESKTOP_CHECK,
  '$l = [CpWin]::Metric(76); $t = [CpWin]::Metric(77); $w = [CpWin]::Metric(78); $h = [CpWin]::Metric(79)',
  "if ($w -lt 1 -or $h -lt 1) { [Console]::Out.WriteLine('nodesktop'); exit 0 }",
  '$full = New-Object System.Drawing.Bitmap($w, $h)',
  '$g = [System.Drawing.Graphics]::FromImage($full)',
  '$g.CopyFromScreen($l, $t, 0, 0, $full.Size)',
  '$g.Dispose()',
  '$tw = [math]::Min(1600, $w)',
  '$th = [math]::Max(1, [int][math]::Round($h * $tw / $w))',
  '$small = New-Object System.Drawing.Bitmap($tw, $th)',
  '$g = [System.Drawing.Graphics]::FromImage($small)',
  '$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
  '$g.DrawImage($full, 0, 0, $tw, $th)',
  '$g.Dispose()',
  '$full.Dispose()',
  "$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1",
  `foreach ($q in 70, 55, 40) { ${ENCODE}; if ($bytes.Length -le ${MAX_JPEG}) { break } }`,
  '$small.Dispose()',
  "[Console]::Out.WriteLine('ok')",
  '[Console]::Out.WriteLine("$l $t $w $h $tw $th")',
  '[Console]::Out.WriteLine($bytes.Length)',
  '[Console]::Out.WriteLine([Convert]::ToBase64String($bytes))',
])

// The first line says whether a person could see the desktop; the rest is the picture.
export function parseCapture(stdout: string): Shot {
  const [state, sizes = '', length = '', body = '', ...extra] = stdout.trim().split(/\r?\n/)
  if (state === 'locked') throw new DesktopError('desktop_locked')
  if (state === 'nodesktop') throw new DesktopError('no_desktop')
  const numbers = /^(-?\d{1,6}) (-?\d{1,6}) (\d{1,6}) (\d{1,6}) (\d{1,5}) (\d{1,6})$/.exec(sizes)
  if (state !== 'ok' || extra.length > 0 || !numbers || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
    throw new DesktopError('failed')
  }
  const [left, top, desktopWidth, desktopHeight, width, height] = numbers.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const jpeg = Buffer.from(body, 'base64')
  if (String(jpeg.length) !== length) throw new DesktopError('failed')
  return checkShot({ width, height, left, top, desktopWidth, desktopHeight }, jpeg)
}

// The part of the desktop that a picture shows must lie on the desktop.
function inside({ area, left, top, desktopWidth, desktopHeight }: Geometry): boolean {
  if (!area) return true
  return (
    area.width >= 1 &&
    area.height >= 1 &&
    area.left >= left &&
    area.top >= top &&
    area.left + area.width <= left + desktopWidth &&
    area.top + area.height <= top + desktopHeight
  )
}

// What a picture must be before it goes to the phone, whoever took it.
export function checkShot(geometry: Geometry, jpeg: Buffer): Shot {
  const { width, height, desktopWidth, desktopHeight } = geometry
  const isJpeg = jpeg[0] === 0xff && jpeg[1] === 0xd8 && jpeg[2] === 0xff
  const sane = width >= 1 && width <= 1600 && height >= 1 && height <= 8192 && desktopWidth >= 1
  if (!isJpeg || jpeg.length > MAX_JPEG || !sane || desktopHeight < 1 || !inside(geometry)) {
    throw new DesktopError('failed')
  }
  return { jpeg, ...geometry }
}

// A frame of the live view from a picture that was taken whole: the same screen gives the same JPEG bytes,
// so the hash of the bytes tells whether anything changed since the last frame that was sent.
export function framed(shot: Shot, since: string | undefined): Frame {
  const hash = createHash('sha1').update(shot.jpeg).digest('hex').slice(0, 16)
  return hash === since ? { same: true, hash } : { ...shot, hash }
}

const VK: Record<string, number> = {
  enter: 0x0d,
  esc: 0x1b,
  tab: 0x09,
  space: 0x20,
  backspace: 0x08,
  delete: 0x2e,
  up: 0x26,
  down: 0x28,
  left: 0x25,
  right: 0x27,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  win: 0x5b,
  ctrl: 0xa2,
  alt: 0xa4,
  shift: 0xa0,
}
// These keys are sent with the extended-key flag, as the keyboard does.
const EXTENDED = new Set([
  'delete',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'win',
])

function keyCode(name: string): number {
  const known = VK[name]
  if (known !== undefined) return known
  if (/^f([1-9]|1[0-2])$/.test(name)) return 0x6f + Number(name.slice(1))
  if (/^[a-z]$/.test(name)) return name.charCodeAt(0) - 32
  return name.charCodeAt(0)
}

// The operations that the script plays, three numbers each: a kind and two values.
// 0 move the pointer (0 to 65535 over the whole desktop), 1 mouse button flags, 2 wheel, 3 key (code, flags: 1 extended, 2 up),
// 4 type one UTF-16 unit, 5 wait in milliseconds.
type Ops = number[]
const MOVE = 0
const BUTTON = 1
const WHEEL = 2
const KEY = 3
const CHAR = 4
const WAIT = 5
const LEFT_DOWN = 0x2
const LEFT_UP = 0x4
const RIGHT_DOWN = 0x8
const RIGHT_UP = 0x10
const WHEEL_DELTA = 120
const DRAG_STEPS = 8

// A picture pixel is a fixed share of what the picture shows, and the pointer is placed by the share
// of the whole virtual desktop (0 to 65535, as SendInput wants). A picture of one monitor first lands
// on that monitor's rectangle, whatever its scale, and then on the desktop.
function point(x: number, y: number, geometry: Geometry | undefined): [number, number] {
  if (!geometry) throw new DesktopError('no_screen')
  if (x >= geometry.width || y >= geometry.height) throw new DesktopError('out_of_range')
  const { area, width, height } = geometry
  if (!area) {
    const share = (value: number, size: number) =>
      Math.min(65535, Math.round(((value + 0.5) * 65536) / size))
    return [share(x, width), share(y, height)]
  }
  const across = (value: number, size: number, start: number, extent: number, whole: number) =>
    Math.min(65535, Math.round(((start + ((value + 0.5) * extent) / size) * 65536) / whole))
  return [
    across(x, width, area.left - geometry.left, area.width, geometry.desktopWidth),
    across(y, height, area.top - geometry.top, area.height, geometry.desktopHeight),
  ]
}

function keysOps(key: string, mods: readonly string[]): Ops {
  const press = (name: string, up: boolean) => [
    KEY,
    keyCode(name),
    (EXTENDED.has(name) ? 1 : 0) | (up ? 2 : 0),
  ]
  return [
    ...mods.flatMap((mod) => press(mod, false)),
    ...press(key, false),
    ...press(key, true),
    ...[...mods].reverse().flatMap((mod) => press(mod, true)),
  ]
}

function textOps(text: string): Ops {
  const ops: Ops = []
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i)
    if (unit === 0x0d) continue
    if (unit === 0x0a) ops.push(...keysOps('enter', []))
    else if (unit === 0x09) ops.push(...keysOps('tab', []))
    else ops.push(CHAR, unit, 0)
  }
  return ops
}

export function plan(action: Action, geometry: Geometry | undefined): Ops {
  switch (action.t) {
    case 'input.mouse': {
      const [x, y] = point(action.x, action.y, geometry)
      if (action.action === 'move') return [MOVE, x, y]
      const [down, up] = action.action === 'right' ? [RIGHT_DOWN, RIGHT_UP] : [LEFT_DOWN, LEFT_UP]
      const click = [BUTTON, down, 0, BUTTON, up, 0]
      return [MOVE, x, y, ...click, ...(action.action === 'double' ? click : [])]
    }
    case 'input.drag': {
      const [x, y] = point(action.x, action.y, geometry)
      const [toX, toY] = point(action.toX, action.toY, geometry)
      const steps = Array.from({ length: DRAG_STEPS }, (_, n) => {
        const share = (n + 1) / DRAG_STEPS
        return [MOVE, Math.round(x + (toX - x) * share), Math.round(y + (toY - y) * share)]
      })
      return [
        MOVE,
        x,
        y,
        BUTTON,
        LEFT_DOWN,
        0,
        WAIT,
        60,
        0,
        ...steps.flatMap((step) => [...step, WAIT, 15, 0]),
        BUTTON,
        LEFT_UP,
        0,
      ]
    }
    case 'input.scroll': {
      const [x, y] = point(action.x, action.y, geometry)
      return [MOVE, x, y, WHEEL, action.steps * WHEEL_DELTA, 0]
    }
    case 'input.text':
      return textOps(action.text)
    case 'input.keys':
      return keysOps(action.key, action.mods)
  }
}

// The keys go down, the click happens, the keys come up in the opposite order.
export function planClick(click: Click, geometry: Geometry | undefined): Ops {
  const [x, y] = point(click.x, click.y, geometry)
  const press = (mod: string, up: boolean) => [
    KEY,
    keyCode(mod),
    (EXTENDED.has(mod) ? 1 : 0) | (up ? 2 : 0),
  ]
  const [down, up] = click.action === 'right' ? [RIGHT_DOWN, RIGHT_UP] : [LEFT_DOWN, LEFT_UP]
  const one = [BUTTON, down, 0, BUTTON, up, 0]
  return [
    ...click.mods.flatMap((mod) => press(mod, false)),
    MOVE,
    x,
    y,
    ...one,
    ...(click.action === 'double' ? one : []),
    ...[...click.mods].reverse().flatMap((mod) => press(mod, true)),
  ]
}

export function inputScript(ops: Ops): string {
  return guarded([
    ...DESKTOP_CHECK,
    `[Console]::Out.WriteLine([CpWin]::Play([int[]]@(${ops.join(',')})))`,
  ])
}

export function createWindowsDesktop(run: Run): WindowsDesktop {
  // One script at a time: two would fight over the pointer and the keyboard.
  let tail: Promise<unknown> = Promise.resolve()
  function alone<T>(job: () => Promise<T>): Promise<T> {
    const next = tail.then(job, job)
    tail = next.catch(() => undefined)
    return next
  }
  const powershell = (input: string, timeoutMs: number) =>
    run(POWERSHELL, ARGS, { input, cwd: '/mnt/c', timeoutMs })

  const play = (ops: Ops) =>
    alone(async () => {
      const result = await powershell(inputScript(ops), INPUT_MS)
      const state = result.stdout.trim()
      if (result.code !== 0) throw new DesktopError('failed')
      if (state === 'locked') throw new DesktopError('desktop_locked')
      if (state === 'nodesktop') throw new DesktopError('no_desktop')
      if (state === 'blocked') throw new DesktopError('input_blocked')
      if (state !== 'ok') throw new DesktopError('failed')
    })

  return {
    capture: () =>
      alone(async () => {
        const result = await powershell(CAPTURE_SCRIPT, CAPTURE_MS)
        if (result.code !== 0) throw new DesktopError('failed')
        return parseCapture(result.stdout)
      }),
    act: (action, geometry) => play(plan(action, geometry)),
    click: (click, geometry) => play(planClick(click, geometry)),
  }
}
