import { type AgentMessage, toBase64Url } from '@copy-pasta/protocol'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { ConnectionLostError, RequestError } from '../net/connection.ts'
import { ScreenTab } from './ScreenTab.tsx'
import { saveMode, saveTipSeen } from './screenPrefs.ts'

const revoked: string[] = []
let made = 0
beforeEach(() => {
  localStorage.clear()
  saveTipSeen()
  made = 0
  revoked.length = 0
  URL.createObjectURL = () => `blob:shot-${++made}`
  URL.revokeObjectURL = (url) => {
    revoked.push(url)
  }
  // The picture is 1600 by 900 and the screen shows it 320 by 180, so one screen pixel is five of the picture.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 320,
    height: 180,
    right: 320,
    bottom: 180,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })
})
afterEach(() => vi.restoreAllMocks())

type Options = {
  visible?: boolean
  canInput?: boolean
  canOpen?: boolean
  canUnlock?: boolean
  canLockState?: boolean
  canMods?: boolean
}

function setup(options: Options = {}) {
  const conn = new FakeConnection()
  const scheduler = new FakeScheduler()
  const props = {
    conn,
    schedule: scheduler.schedule,
    visible: true,
    laptopId: 'LAPTOP',
    canInput: true,
    canOpen: true,
    canUnlock: false,
    ...options,
  }
  const view = render(<ScreenTab {...props} />)
  return {
    conn,
    scheduler,
    view,
    props,
    user: userEvent.setup(),
    show: (next: Options) => view.rerender(<ScreenTab {...props} {...next} />),
  }
}

const IMAGE = (re: string): AgentMessage => ({
  t: 'screen.image',
  re,
  parts: 1,
  bytes: 3,
  width: 1600,
  height: 900,
  left: 0,
  top: 0,
  desktopWidth: 1920,
  desktopHeight: 1080,
})

// Answers the last request, which must be a screen.get, with a three byte picture.
async function serve(conn: FakeConnection) {
  const entry = conn.waiting.findLast((waiting) => waiting.message.t === 'screen.get')
  const message = entry?.message
  if (message?.t !== 'screen.get' || !entry) throw new Error('no screen request')
  await act(async () => {
    conn.emit({
      t: 'screen.part',
      shot: message.re,
      index: 0,
      data: toBase64Url(new Uint8Array([0xff, 0xd8, 0xff])),
    })
    entry.resolve(IMAGE(message.re))
  })
}

async function ready(options: Options = {}) {
  const rig = setup(options)
  await serve(rig.conn)
  return rig
}

const view = () => screen.getByRole('region', { name: 'Laptop screen' })
const picture = () => screen.getByRole('img', { name: 'The laptop screen' })
const answerOk = (conn: FakeConnection) =>
  act(async () => conn.last.resolve({ t: 'ok', re: `r${conn.waiting.length}` }))

// A finger: each call is one pointer event, with times as the test sets them.
const finger = (type: 'Down' | 'Move' | 'Up', id: number, x: number, y: number, extra = {}) =>
  fireEvent[`pointer${type}`](view(), {
    pointerId: id,
    clientX: x,
    clientY: y,
    pointerType: 'touch',
    ...extra,
  })
const tap = (x: number, y: number, id = 1) => {
  finger('Down', id, x, y)
  finger('Up', id, x, y)
}
async function menu(user: ReturnType<typeof userEvent.setup>, item: string) {
  await user.click(screen.getByRole('button', { name: 'More screen actions' }))
  await user.click(screen.getByRole('menuitem', { name: item }))
}
const last = (conn: FakeConnection) => conn.last.message

describe('showing the screen', () => {
  it('asks for nothing while the tab is not on screen', () => {
    const { conn } = setup({ visible: false })
    expect(conn.waiting).toHaveLength(0)
    expect(screen.getByText('Nothing to show')).toBeInTheDocument()
  })

  it('reads the screen when it is shown, and draws it in the room it has', async () => {
    const { conn } = setup()
    expect(conn.last.message).toEqual({ t: 'screen.get', re: 'r1' })
    expect(screen.getByText('Loading the screen')).toBeInTheDocument()
    await serve(conn)
    expect(picture()).toHaveAttribute('src', 'blob:shot-1')
    expect(picture()).toHaveAttribute('width', '1600')
    expect(picture()).toHaveAttribute('height', '900')
    expect(picture().parentElement?.style.width).toBe('320px')
    expect(picture().parentElement?.style.height).toBe('180px')
  })

  it('reads it again on Refresh and frees the old picture', async () => {
    const { conn, user } = await ready()
    await menu(user, 'Refresh')
    expect(conn.waiting).toHaveLength(2)
    await serve(conn)
    expect(picture()).toHaveAttribute('src', 'blob:shot-2')
    expect(revoked).toEqual(['blob:shot-1'])
  })

  it('reads once more, not twice at once, when a refresh comes during a read', async () => {
    const { conn, scheduler, user } = await ready()
    tap(160, 90)
    scheduler.fireMs(300)
    await answerOk(conn)
    await menu(user, 'Refresh')
    expect(conn.waiting).toHaveLength(3)
    scheduler.fireMs(400)
    expect(conn.waiting).toHaveLength(3)
    await serve(conn)
    expect(conn.waiting).toHaveLength(4)
    await serve(conn)
    expect(picture()).toHaveAttribute('src', 'blob:shot-3')
    expect(conn.waiting).toHaveLength(4)
  })

  it('does not offer Refresh while it is reading', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'More screen actions' }))
    expect(screen.getByRole('menuitem', { name: 'Refresh' })).toBeDisabled()
  })

  it('says why in plain words when the laptop cannot show its screen', async () => {
    const { conn } = setup()
    await act(async () =>
      conn.last.reject(new RequestError('desktop_locked', 'The laptop is locked.')),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('The laptop is locked.')
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('Nothing to show')).toBeInTheDocument()
  })

  it('shows an error when the picture cannot be decoded', async () => {
    await ready()
    fireEvent.error(picture())
    expect(screen.getByRole('alert')).toHaveTextContent('The picture could not be shown')
  })
})

describe('dropping the picture', () => {
  it('frees it and forgets it when the tab leaves the screen', async () => {
    const { show } = await ready()
    show({ visible: false })
    expect(screen.queryByRole('img')).toBeNull()
    expect(revoked).toEqual(['blob:shot-1'])
    expect(screen.getByText('Nothing to show')).toBeInTheDocument()
  })

  it('frees it when the tab goes away', async () => {
    const { view: rendered } = await ready()
    rendered.unmount()
    expect(revoked).toEqual(['blob:shot-1'])
  })

  it('throws away a picture that arrives after the tab was left', async () => {
    const { conn, show } = setup()
    show({ visible: false })
    await serve(conn)
    expect(screen.queryByRole('img')).toBeNull()
    expect(revoked).toEqual(['blob:shot-1'])
  })

  it('ignores a failure that arrives after the tab was left', async () => {
    const { conn, show } = setup()
    show({ visible: false })
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('reads again when the tab comes back, even while an old read was still waiting', async () => {
    const { conn, show } = setup()
    show({ visible: false })
    show({ visible: true })
    expect(conn.waiting).toHaveLength(2)
    await serve(conn)
    expect(picture()).toHaveAttribute('src', 'blob:shot-1')
  })

  it('forgets a tap that was waiting for its second', async () => {
    const { conn, scheduler, show } = await ready()
    tap(160, 90)
    show({ visible: false })
    expect(scheduler.pending).toHaveLength(0)
    expect(conn.waiting).toHaveLength(1)
  })

  it('does nothing for a tap before there is a picture', () => {
    const { conn, scheduler } = setup()
    tap(160, 90)
    expect(scheduler.pending).toHaveLength(0)
    expect(conn.waiting).toHaveLength(1)
  })
})

describe('the trackpad', () => {
  it('clicks where the pointer is, which is the middle at first, after the double-tap time', async () => {
    const { conn, scheduler } = await ready()
    tap(10, 10)
    expect(conn.waiting).toHaveLength(1)
    scheduler.fireMs(300)
    expect(last(conn)).toEqual({ t: 'input.mouse', re: 'r2', action: 'click', x: 800, y: 450 })
    await answerOk(conn)
    scheduler.fireMs(400)
    expect(last(conn)).toEqual({ t: 'screen.get', re: 'r3' })
  })

  it('sends one double click for two quick taps', async () => {
    const { conn, scheduler } = await ready()
    tap(10, 10)
    tap(12, 10)
    expect(last(conn)).toEqual({ t: 'input.mouse', re: 'r2', action: 'double', x: 800, y: 450 })
    expect(scheduler.pending.map((job) => job.ms)).not.toContain(300)
  })

  it('moves the pointer by how far the finger moved, not to where it is', async () => {
    const { conn, scheduler } = await ready()
    finger('Down', 1, 100, 100)
    finger('Move', 1, 120, 100)
    finger('Up', 1, 120, 100)
    expect(scheduler.pending).toHaveLength(0)
    tap(5, 5)
    scheduler.fireMs(300)
    const sent = last(conn)
    if (sent.t !== 'input.mouse') throw new Error('not a click')
    expect(sent.x).toBeGreaterThan(800)
    expect(sent.x).toBeLessThan(1200)
    expect(sent.y).toBe(450)
  })

  it('draws the pointer on the picture, not under the finger, and hides it in touch mode', async () => {
    const { user } = await ready()
    const stage = picture().parentElement
    const pointer = stage?.querySelector('.desk-pointer') as HTMLElement
    expect(pointer.style.left).toBe('50%')
    expect(pointer.style.top).toBe('50%')
    finger('Down', 1, 100, 100)
    finger('Move', 1, 140, 100)
    expect(Number.parseFloat(pointer.style.left)).toBeGreaterThan(50)
    finger('Up', 1, 140, 100)
    await menu(user, 'Use touch mode')
    expect(stage?.querySelector('.desk-pointer')).toBeNull()
  })

  it('right clicks at the pointer for a two-finger tap', async () => {
    const { conn } = await ready()
    finger('Down', 1, 100, 100)
    finger('Down', 2, 160, 100)
    finger('Up', 1, 100, 100)
    finger('Up', 2, 160, 100)
    expect(last(conn)).toEqual({ t: 'input.mouse', re: 'r2', action: 'right', x: 800, y: 450 })
  })

  it('scrolls with two fingers, a notch for each 40 pixels, upward fingers being a wheel down', async () => {
    const { conn } = await ready()
    finger('Down', 1, 100, 100)
    finger('Down', 2, 160, 100)
    for (const y of [85, 70, 55]) {
      finger('Move', 1, 100, y)
      finger('Move', 2, 160, y)
    }
    expect(last(conn)).toEqual({ t: 'input.scroll', re: 'r2', x: 800, y: 450, steps: -1 })
    finger('Up', 1, 100, 55)
    finger('Up', 2, 160, 55)
    expect(conn.waiting).toHaveLength(2)
  })

  it('drags with a double tap and hold, then moving, and sends it as one drag when the finger lifts', async () => {
    const { conn, scheduler } = await ready()
    tap(100, 100)
    finger('Down', 1, 100, 100)
    scheduler.fireMs(180)
    finger('Move', 1, 200, 100)
    finger('Up', 1, 200, 100)
    const sent = last(conn)
    if (sent.t !== 'input.drag') throw new Error('not a drag')
    expect([sent.x, sent.y]).toEqual([800, 450])
    expect(sent.toX).toBeGreaterThan(800)
    expect(sent.toY).toBe(450)
  })

  it('sends no drag that went nowhere', async () => {
    const { conn, scheduler } = await ready()
    tap(100, 100)
    finger('Down', 1, 100, 100)
    scheduler.fireMs(180)
    finger('Up', 1, 100, 100)
    expect(conn.waiting).toHaveLength(1)
  })

  it('zooms with a pinch, and keeps the zoom until it is reset', async () => {
    const { user } = await ready()
    finger('Down', 1, 140, 90)
    finger('Down', 2, 180, 90)
    finger('Move', 2, 280, 90)
    const stage = picture().parentElement as HTMLElement
    expect(stage.style.transform).toContain('scale(3.5)')
    finger('Up', 1, 140, 90)
    finger('Up', 2, 280, 90)
    await menu(user, 'Zoom reset')
    expect(stage.style.transform).toContain('scale(1)')
    await user.click(screen.getByRole('button', { name: 'More screen actions' }))
    expect(screen.getByRole('menuitem', { name: 'Zoom reset' })).toBeDisabled()
  })

  it('moves the picture along when the pointer reaches the edge of a zoomed picture', async () => {
    const { user } = await ready()
    await menu(user, 'Zoom in')
    await menu(user, 'Zoom in')
    const stage = picture().parentElement as HTMLElement
    const before = stage.style.transform
    for (let n = 0; n < 6; n += 1) {
      finger('Down', 1, 10, 100)
      finger('Move', 1, 150, 100)
      finger('Up', 1, 150, 100)
    }
    expect(stage.style.transform).not.toBe(before)
  })

  it('ignores a palm and three fingers', async () => {
    const { conn, scheduler } = await ready()
    finger('Down', 1, 100, 100, { width: 120, height: 120 })
    finger('Up', 1, 100, 100)
    expect(scheduler.pending).toHaveLength(0)
    finger('Down', 1, 10, 10)
    finger('Down', 2, 50, 10)
    finger('Down', 3, 90, 10)
    for (const id of [1, 2, 3]) finger('Up', id, 10, 10)
    expect(scheduler.pending).toHaveLength(0)
    expect(conn.waiting).toHaveLength(1)
  })

  it('stops the gesture when the browser takes the touch', async () => {
    const { scheduler } = await ready()
    finger('Down', 1, 100, 100)
    fireEvent.pointerCancel(view(), { pointerId: 1 })
    finger('Up', 1, 100, 100)
    expect(scheduler.pending).toHaveLength(0)
  })

  it('keeps Safari from zooming the page', async () => {
    await ready()
    const event = new Event('gesturestart', { cancelable: true })
    view().dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('shows a click that failed, and does not refresh', async () => {
    const { conn, scheduler } = await ready()
    tap(160, 90)
    scheduler.fireMs(300)
    await act(async () =>
      conn.last.reject(new RequestError('input_blocked', 'Windows blocked the input.')),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Windows blocked the input.')
    expect(scheduler.pending).toHaveLength(0)
  })

  it('shows a plain message when the connection is lost, and for an answer that is not ok', async () => {
    const { conn, scheduler } = await ready()
    tap(160, 90)
    scheduler.fireMs(300)
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(screen.getByRole('alert')).toHaveTextContent('The laptop is not connected')
    tap(160, 90)
    scheduler.fireMs(300)
    await act(async () =>
      conn.last.resolve({ t: 'sys.info', re: 'r3', os: 'wsl', power: [], shells: [] }),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong')
  })
})

describe('touch mode', () => {
  async function touch() {
    saveMode('touch')
    return ready()
  }

  it('is remembered on the phone, and chosen from the menu', async () => {
    const first = await ready()
    await menu(first.user, 'Use touch mode')
    expect(localStorage.getItem('copy-pasta:screen-mode')).toBe('touch')
    await first.user.click(screen.getByRole('button', { name: 'More screen actions' }))
    expect(screen.getByRole('menuitem', { name: 'Use trackpad mode' })).toBeInTheDocument()
    await first.user.click(screen.getByRole('menuitem', { name: 'Use trackpad mode' }))
    expect(localStorage.getItem('copy-pasta:screen-mode')).toBe('trackpad')
  })

  it('clicks where the finger touched', async () => {
    const { conn, scheduler } = await touch()
    tap(80, 45)
    scheduler.fireMs(300)
    expect(last(conn)).toEqual({ t: 'input.mouse', re: 'r2', action: 'click', x: 400, y: 225 })
  })

  it('right clicks after a long press', async () => {
    const { conn, scheduler } = await touch()
    finger('Down', 1, 80, 45)
    scheduler.fireMs(500)
    expect(last(conn)).toEqual({ t: 'input.mouse', re: 'r2', action: 'right', x: 400, y: 225 })
  })

  it('scrolls with two fingers at the middle of them', async () => {
    const { conn } = await touch()
    finger('Down', 1, 100, 100)
    finger('Down', 2, 160, 100)
    for (const y of [115, 130, 145]) {
      finger('Move', 1, 100, y)
      finger('Move', 2, 160, y)
    }
    expect(last(conn)).toEqual({ t: 'input.scroll', re: 'r2', x: 650, y: 725, steps: 1 })
  })

  it('moves a zoomed picture with one finger', async () => {
    const { user } = await touch()
    await menu(user, 'Zoom in')
    const stage = picture().parentElement as HTMLElement
    const before = stage.style.transform
    finger('Down', 1, 100, 100)
    finger('Move', 1, 130, 100)
    finger('Up', 1, 130, 100)
    expect(stage.style.transform).not.toBe(before)
  })

  it('does nothing for a tap outside the picture', async () => {
    const { scheduler } = await touch()
    tap(900, 900)
    scheduler.fireMs(300)
    expect(scheduler.pending).toHaveLength(0)
  })

  it('drags from where the finger went down to where it came up, after Start drag', async () => {
    const { conn, user } = await touch()
    await menu(user, 'Start drag')
    finger('Down', 1, 80, 45)
    finger('Move', 1, 160, 90)
    finger('Up', 1, 160, 90)
    expect(last(conn)).toEqual({
      t: 'input.drag',
      re: 'r2',
      x: 400,
      y: 225,
      toX: 800,
      toY: 450,
    })
  })

  it('does not drag to a point outside the picture', async () => {
    const { conn, user } = await touch()
    await menu(user, 'Start drag')
    finger('Down', 1, 80, 45)
    finger('Move', 1, 900, 900)
    finger('Up', 1, 900, 900)
    expect(conn.waiting).toHaveLength(1)
  })
})

describe('the size of the room', () => {
  it('follows the room the picture has, and stops watching when the tab goes away', async () => {
    let resize: () => void = () => undefined
    const disconnect = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize = callback
        }
        observe() {}
        disconnect = disconnect
      },
    )
    const { view: rendered } = await ready()
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    box.mockReturnValue({ left: 0, top: 0, width: 160, height: 300 } as DOMRect)
    act(() => resize())
    expect(picture().parentElement?.style.width).toBe('160px')
    expect(picture().parentElement?.style.height).toBe('90px')
    act(() => resize())
    rendered.unmount()
    expect(disconnect).toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe('the keyboard button', () => {
  it('keeps the focus where it is when it is pressed', async () => {
    await ready()
    const button = screen.getByRole('button', { name: 'Keyboard' })
    expect(fireEvent.pointerDown(button)).toBe(false)
    expect(fireEvent.mouseDown(button)).toBe(false)
  })
})

describe('the same actions as buttons', () => {
  it.each([
    ['Click at pointer', { action: 'click' }],
    ['Right click at pointer', { action: 'right' }],
  ])('%s', async (label, expected) => {
    const { conn, user } = await ready()
    await menu(user, label)
    expect(last(conn)).toEqual({ t: 'input.mouse', re: 'r2', x: 800, y: 450, ...expected })
  })

  it.each([
    ['Scroll up', 5],
    ['Scroll down', -5],
  ])('%s', async (label, steps) => {
    const { conn, user } = await ready()
    await menu(user, label)
    expect(last(conn)).toEqual({ t: 'input.scroll', re: 'r2', x: 800, y: 450, steps })
  })

  it('starts a drag that the next touch carries out', async () => {
    const { conn, user } = await ready()
    await menu(user, 'Start drag')
    finger('Down', 1, 100, 100)
    finger('Move', 1, 200, 100)
    finger('Up', 1, 200, 100)
    expect(last(conn)).toMatchObject({ t: 'input.drag', x: 800, y: 450 })
  })

  it('zooms in and out, and resets', async () => {
    const { user } = await ready()
    const stage = picture().parentElement as HTMLElement
    await menu(user, 'Zoom in')
    expect(stage.style.transform).toContain('scale(1.5)')
    await menu(user, 'Zoom out')
    expect(stage.style.transform).toContain('scale(1)')
  })

  it('does nothing before there is a picture', async () => {
    const { conn, user } = setup()
    await menu(user, 'Click at pointer')
    expect(conn.waiting).toHaveLength(1)
  })

  it('offers only what the laptop can do', async () => {
    const { user } = await ready({ canInput: false, canOpen: false })
    await user.click(screen.getByRole('button', { name: 'More screen actions' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Refresh',
      'Zoom reset',
    ])
    expect(screen.queryByRole('button', { name: 'Keyboard' })).toBeNull()
  })
})

describe('the tip', () => {
  it('shows once, until it is closed, and again from the menu', async () => {
    localStorage.clear()
    const { user } = await ready()
    expect(screen.getByText('Move: drag one finger')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByText('Move: drag one finger')).toBeNull()
    expect(localStorage.getItem('copy-pasta:screen-tip')).toBe('seen')
    await menu(user, 'Show tips')
    expect(screen.getByText('Right click: two-finger tap')).toBeInTheDocument()
  })

  it('does not show for a laptop that takes no input', async () => {
    localStorage.clear()
    await ready({ canInput: false })
    expect(screen.queryByText('Move: drag one finger')).toBeNull()
  })
})

describe('the keyboard and keys', () => {
  const field = () => screen.getByLabelText('Type on the laptop')
  const keyRow = () => screen.getByRole('toolbar', { name: 'Keys' })

  async function typing(options: Options = {}) {
    const rig = await ready(options)
    await rig.user.click(screen.getByRole('button', { name: 'Keyboard' }))
    return rig
  }

  it('opens the phone keyboard with the key row, and closes both again', async () => {
    const { user } = await typing()
    expect(field()).toHaveFocus()
    expect(keyRow()).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keyboard' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Keyboard' }))
    expect(field()).not.toHaveFocus()
    expect(screen.queryByRole('toolbar', { name: 'Keys' })).toBeNull()
  })

  it.each([
    ['Esc', 'esc'],
    ['Tab', 'tab'],
    ['Left', 'left'],
    ['Down', 'down'],
    ['Up', 'up'],
    ['Right', 'right'],
    ['Enter', 'enter'],
    ['Backspace', 'backspace'],
  ])('presses %s', async (label, key) => {
    const { conn, user } = await typing()
    await user.click(within(keyRow()).getByRole('button', { name: label }))
    expect(last(conn)).toEqual({ t: 'input.keys', re: 'r2', key, mods: [] })
  })

  it('keeps the focus on the field when a key is tapped', async () => {
    await typing()
    const down = fireEvent.mouseDown(screen.getByRole('button', { name: 'Esc' }))
    expect(down).toBe(false)
    expect(fireEvent.pointerDown(screen.getByRole('button', { name: 'Esc' }))).toBe(false)
  })

  it('shows the function keys behind Fn', async () => {
    const { conn, user } = await typing()
    expect(screen.queryByRole('button', { name: 'F5' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Fn' }))
    await user.click(screen.getByRole('button', { name: 'F5' }))
    expect(last(conn)).toEqual({ t: 'input.keys', re: 'r2', key: 'f5', mods: [] })
    await user.click(screen.getByRole('button', { name: 'Fn' }))
    expect(screen.queryByRole('button', { name: 'F5' })).toBeNull()
  })

  it('names the Win key Cmd on a Mac', async () => {
    const { conn } = setup()
    conn.set({
      system: { os: 'darwin', power: [], shells: [] },
    } as never)
    await serve(conn)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Keyboard' }))
    expect(screen.getByRole('button', { name: 'Cmd' })).toBeInTheDocument()
  })

  it('applies a modifier to the next key only, and shows it', async () => {
    const { conn, user } = await typing()
    const ctrl = screen.getByRole('button', { name: 'Ctrl' })
    await user.click(ctrl)
    expect(ctrl).toHaveAttribute('aria-pressed', 'true')
    expect(ctrl).toHaveClass('mod-once')
    await user.click(screen.getByRole('button', { name: 'Esc' }))
    expect(last(conn)).toEqual({ t: 'input.keys', re: 'r2', key: 'esc', mods: ['ctrl'] })
    expect(ctrl).toHaveAttribute('aria-pressed', 'false')
    await user.click(screen.getByRole('button', { name: 'Esc' }))
    expect(last(conn)).toMatchObject({ mods: [] })
  })

  it('locks a modifier with two quick taps, keeps it for every key, and lets go with a tap', async () => {
    const now = vi.spyOn(Date, 'now')
    now.mockReturnValue(1000)
    const { conn, user } = await typing()
    const shift = screen.getByRole('button', { name: 'Shift' })
    await user.click(shift)
    now.mockReturnValue(1200)
    await user.click(shift)
    const locked = screen.getByRole('button', { name: 'Shift, locked' })
    expect(locked).toHaveClass('mod-locked')
    await user.click(screen.getByRole('button', { name: 'Tab' }))
    await user.click(screen.getByRole('button', { name: 'Tab' }))
    expect(conn.waiting.slice(-2).map((entry) => entry.message)).toEqual([
      { t: 'input.keys', re: 'r2', key: 'tab', mods: ['shift'] },
      { t: 'input.keys', re: 'r3', key: 'tab', mods: ['shift'] },
    ])
    now.mockReturnValue(9000)
    await user.click(locked)
    expect(screen.getByRole('button', { name: 'Shift' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('types what the keyboard gives as text', async () => {
    const { conn } = await typing()
    fireEvent.input(field(), { target: { value: '\u200ba+b é' } })
    expect(last(conn)).toEqual({ t: 'input.text', re: 'r2', text: 'a+b é' })
    expect((field() as HTMLTextAreaElement).value).toBe('\u200b')
  })

  it('sends a backspace for the marker being deleted, and for a word being shortened', async () => {
    const { conn } = await typing()
    fireEvent.input(field(), { target: { value: '' } })
    expect(last(conn)).toEqual({ t: 'input.keys', re: 'r2', key: 'backspace', mods: [] })
    expect((field() as HTMLTextAreaElement).value).toBe('\u200b')
    fireEvent.compositionStart(field())
    fireEvent.input(field(), { target: { value: '\u200bteh' } })
    expect(last(conn)).toMatchObject({ t: 'input.text', text: 'teh' })
    fireEvent.input(field(), { target: { value: '\u200bthe' } })
    expect(conn.waiting.slice(-3).map((entry) => entry.message)).toMatchObject([
      { key: 'backspace' },
      { key: 'backspace' },
      { text: 'he' },
    ])
    fireEvent.input(field(), { target: { value: 'the' } })
    expect((field() as HTMLTextAreaElement).value).toBe('\u200bthe')
    fireEvent.compositionEnd(field())
    expect((field() as HTMLTextAreaElement).value).toBe('\u200b')
  })

  it('sends Enter as a key and keeps the new line out of the field', async () => {
    const { conn } = await typing()
    expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(false)
    expect(last(conn)).toEqual({ t: 'input.keys', re: 'r2', key: 'enter', mods: [] })
    const before = conn.waiting.length
    fireEvent.keyDown(field(), { key: 'a' })
    expect(conn.waiting).toHaveLength(before)
  })

  it('sends a letter as a key while a modifier is on', async () => {
    const { conn, user } = await typing()
    await user.click(screen.getByRole('button', { name: 'Ctrl' }))
    fireEvent.input(field(), { target: { value: '\u200bC' } })
    expect(last(conn)).toEqual({ t: 'input.keys', re: 'r2', key: 'c', mods: ['ctrl'] })
    fireEvent.input(field(), { target: { value: '\u200bé' } })
    expect(last(conn)).toMatchObject({ t: 'input.text', text: 'é' })
  })

  it('refuses text over 4 KB without sending it', async () => {
    const { conn } = await typing()
    fireEvent.input(field(), { target: { value: `\u200b${'a'.repeat(4097)}` } })
    expect(screen.getByRole('alert')).toHaveTextContent('Too long')
    expect(conn.waiting).toHaveLength(1)
  })

  it('shows what the laptop said when typing fails', async () => {
    const { conn } = await typing()
    fireEvent.input(field(), { target: { value: '\u200ba' } })
    await act(async () =>
      conn.last.reject(new RequestError('desktop_locked', 'The laptop is locked.')),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('The laptop is locked.')
  })
})

describe('clicking with a key held', () => {
  async function held(options: Options = {}) {
    const rig = await ready(options)
    await rig.user.click(screen.getByRole('button', { name: 'Keyboard' }))
    await rig.user.click(screen.getByRole('button', { name: 'Shift' }))
    return rig
  }

  it('sends the click with the key, once, when the laptop can', async () => {
    const { conn, scheduler } = await held({ canMods: true })
    tap(10, 10)
    act(() => scheduler.fireMs(300))
    expect(last(conn)).toEqual({
      t: 'input.click',
      re: 'r2',
      action: 'click',
      x: 800,
      y: 450,
      mods: ['shift'],
    })
    expect(screen.getByRole('button', { name: 'Shift' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('sends a plain click and says so when the laptop cannot', async () => {
    const { conn, scheduler } = await held()
    tap(10, 10)
    act(() => scheduler.fireMs(300))
    expect(last(conn)).toMatchObject({ t: 'input.mouse', action: 'click' })
    await answerOk(conn)
    expect(screen.getByRole('status')).toHaveTextContent('cannot click with a key held')
  })
})

describe('opening a path', () => {
  async function opened(options: Options = {}) {
    const rig = await ready(options)
    await menu(rig.user, 'Open a folder or file')
    return rig
  }

  it.each([
    ['Documents', 'documents'],
    ['Downloads', 'downloads'],
    ['Desktop', 'desktop'],
    ['Home folder', 'home'],
  ])('opens the %s place', async (label, place) => {
    const { conn, user } = await opened()
    await user.click(screen.getByRole('button', { name: label }))
    expect(last(conn)).toEqual({ t: 'open.place', re: 'r2', place })
    await answerOk(conn)
    expect(screen.getByRole('status')).toHaveTextContent('Opened on the laptop.')
  })

  it('opens a typed path, trimmed, and clears the field', async () => {
    const { conn, user } = await opened()
    expect(screen.getByRole('button', { name: 'Open path' })).toBeDisabled()
    await user.type(screen.getByLabelText('Path to open'), '  C:\\Users\\me\\My Files  ')
    await user.click(screen.getByRole('button', { name: 'Open path' }))
    expect(last(conn)).toEqual({ t: 'open.path', re: 'r2', path: 'C:\\Users\\me\\My Files' })
    await answerOk(conn)
    expect(screen.getByLabelText('Path to open')).toHaveValue('')
  })

  it('keeps the path and shows what the laptop said when there is nothing there', async () => {
    const { conn, user } = await opened()
    await user.type(screen.getByLabelText('Path to open'), '/nowhere')
    await user.click(screen.getByRole('button', { name: 'Open path' }))
    await act(async () =>
      conn.last.reject(new RequestError('not_found', 'There is nothing at that path.')),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('There is nothing at that path.')
    expect(screen.getByLabelText('Path to open')).toHaveValue('/nowhere')
  })

  it.each(['docs/a', '\\\\host\\share', '//host/share', `/${'a'.repeat(1024)}`])(
    'refuses %s without sending it',
    async (path) => {
      const { conn, user } = await opened()
      await user.click(screen.getByLabelText('Path to open'))
      await user.paste(path)
      await user.click(screen.getByRole('button', { name: 'Open path' }))
      expect(screen.getByRole('alert')).toHaveTextContent('Give the whole path')
      expect(conn.waiting).toHaveLength(1)
    },
  )

  it('closes, and is not in the menu when the laptop did not list it', async () => {
    const { user } = await opened()
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByLabelText('Path to open')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'More screen actions' }))
    expect(screen.getByRole('menuitem', { name: 'Open a folder or file' })).toBeInTheDocument()
    cleanup()
    await ready({ canOpen: false })
    await userEvent.setup().click(screen.getByRole('button', { name: 'More screen actions' }))
    expect(screen.queryByRole('menuitem', { name: 'Open a folder or file' })).toBeNull()
  })
})

describe('unlocking the laptop', () => {
  it('shows no item unless the laptop listed unlock', async () => {
    const { user } = await ready()
    await user.click(screen.getByRole('button', { name: 'More screen actions' }))
    expect(screen.queryByRole('menuitem', { name: 'Unlock laptop' })).toBeNull()
  })

  it('asks the laptop to unlock, sends no PIN, and says so when it worked', async () => {
    const { conn, user, scheduler } = await ready({ canUnlock: true })
    await menu(user, 'Unlock laptop')
    expect(last(conn)).toEqual({ t: 'desk.unlock', re: 'r2' })
    await answerOk(conn)
    expect(screen.getByRole('status')).toHaveTextContent('The laptop is unlocked.')
    scheduler.fireMs(400)
    expect(last(conn).t).toBe('screen.get')
  })

  it('shows what the laptop said when it refuses', async () => {
    const { conn, user } = await ready({ canUnlock: true })
    await menu(user, 'Unlock laptop')
    await act(async () =>
      conn.last.reject(
        new RequestError('forbidden', 'Only the owner device can unlock the laptop.'),
      ),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Only the owner device')
  })
})

describe('showing Unlock laptop only while the laptop is locked', () => {
  const asks = (conn: FakeConnection) =>
    conn.waiting.filter((entry) => entry.message.t === 'desk.get')
  const answer = (conn: FakeConnection, locked: boolean) =>
    act(async () => asks(conn).at(-1)?.resolve({ t: 'desk.state', re: 'x', locked }))
  const item = () => screen.queryByRole('menuitem', { name: 'Unlock laptop' })
  const open = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'More screen actions' }))

  it('asks nothing when the laptop cannot say, and keeps the item', async () => {
    const { conn, user } = await ready({ canUnlock: true })
    expect(asks(conn)).toHaveLength(0)
    await open(user)
    expect(item()).not.toBeNull()
  })

  it('asks nothing when unlock is not listed or the tab is not shown', () => {
    const first = setup({ canLockState: true })
    expect(asks(first.conn)).toHaveLength(0)
    cleanup()
    const second = setup({ canUnlock: true, canLockState: true, visible: false })
    expect(asks(second.conn)).toHaveLength(0)
  })

  it('keeps the item until the laptop answers, hides it when unlocked, and shows it when locked', async () => {
    const { conn, user, scheduler } = await ready({ canUnlock: true, canLockState: true })
    expect(asks(conn)).toHaveLength(1)
    expect(asks(conn)[0]?.message).toEqual({ t: 'desk.get', re: expect.any(String) })
    await open(user)
    expect(item()).not.toBeNull()
    await user.keyboard('{Escape}')
    await answer(conn, false)
    await open(user)
    expect(item()).toBeNull()
    await user.keyboard('{Escape}')
    await act(async () => scheduler.fireMs(3000))
    expect(asks(conn)).toHaveLength(2)
    await answer(conn, true)
    await open(user)
    expect(item()).not.toBeNull()
  })

  it('keeps the item and asks again when the answer is odd or fails', async () => {
    const { conn, user, scheduler } = await ready({ canUnlock: true, canLockState: true })
    await act(async () => asks(conn)[0]?.resolve({ t: 'ok', re: 'x' }))
    await act(async () => scheduler.fireMs(3000))
    await act(async () => asks(conn)[1]?.reject(new RequestError('failed', 'no')))
    expect(scheduler.pending.some((job) => job.ms === 3000)).toBe(true)
    await open(user)
    expect(item()).not.toBeNull()
  })

  it('hides the item after a successful unlock, and not after a refusal', async () => {
    const { conn, user } = await ready({ canUnlock: true, canLockState: true })
    await answer(conn, true)
    await menu(user, 'Unlock laptop')
    await act(async () =>
      conn.last.reject(
        new RequestError('forbidden', 'Only the owner device can unlock the laptop.'),
      ),
    )
    await open(user)
    expect(item()).not.toBeNull()
    await user.keyboard('{Escape}')
    await menu(user, 'Unlock laptop')
    await answerOk(conn)
    await open(user)
    expect(item()).toBeNull()
  })

  it('stops asking when the tab goes away or the answer comes late', async () => {
    const { conn, scheduler, show } = await ready({ canUnlock: true, canLockState: true })
    show({ visible: false })
    expect(scheduler.pending.filter((job) => job.ms === 3000)).toHaveLength(0)
    await answer(conn, false)
    expect(scheduler.pending.filter((job) => job.ms === 3000)).toHaveLength(0)
  })
})
