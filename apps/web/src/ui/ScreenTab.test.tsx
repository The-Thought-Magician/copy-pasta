import { type AgentMessage, toBase64Url } from '@copy-pasta/protocol'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { ConnectionLostError, RequestError } from '../net/connection.ts'
import { ScreenTab } from './ScreenTab.tsx'

const revoked: string[] = []
let made = 0
beforeEach(() => {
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
  const { message } = conn.last
  if (message.t !== 'screen.get') throw new Error(`not a screen request: ${message.t}`)
  await act(async () => {
    conn.emit({
      t: 'screen.part',
      shot: message.re,
      index: 0,
      data: toBase64Url(new Uint8Array([0xff, 0xd8, 0xff])),
    })
    conn.last.resolve(IMAGE(message.re))
  })
}

async function ready(options: Options = {}) {
  const rig = setup(options)
  await serve(rig.conn)
  return rig
}

const view = () => screen.getByRole('region', { name: 'Laptop screen' })
const picture = () => screen.getByRole('img', { name: 'The laptop screen' })
const tap = (x: number, y: number) => {
  fireEvent.pointerDown(view(), { clientX: x, clientY: y })
  fireEvent.pointerUp(view(), { clientX: x, clientY: y })
}
const swipe = (x: number, y: number, toX: number, toY: number) => {
  fireEvent.pointerDown(view(), { clientX: x, clientY: y })
  fireEvent.pointerUp(view(), { clientX: toX, clientY: toY })
}
const answerOk = (conn: FakeConnection) =>
  act(async () => conn.last.resolve({ t: 'ok', re: `r${conn.waiting.length}` }))

describe('showing the screen', () => {
  it('asks for nothing while the tab is not on screen', () => {
    const { conn } = setup({ visible: false })
    expect(conn.waiting).toHaveLength(0)
    expect(screen.getByText('Nothing to show')).toBeInTheDocument()
  })

  it('reads the screen when it is shown and keeps the space for it', async () => {
    const { conn } = setup()
    expect(conn.last.message).toEqual({ t: 'screen.get', re: 'r1' })
    expect(screen.getByText('Loading the screen')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Loading' })).toBeDisabled()
    await serve(conn)
    expect(picture()).toHaveAttribute('src', 'blob:shot-1')
    expect(picture()).toHaveAttribute('width', '1600')
    expect(picture()).toHaveAttribute('height', '900')
    expect(view().style.aspectRatio).toBe('1600 / 900')
    expect(screen.getByText(/^Taken \d/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled()
  })

  it('reads it again on Refresh and frees the old picture', async () => {
    const { conn, user } = await ready()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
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
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(conn.waiting).toHaveLength(3)
    scheduler.fireMs(400)
    expect(conn.waiting).toHaveLength(3)
    await serve(conn)
    expect(conn.waiting).toHaveLength(4)
    await serve(conn)
    expect(picture()).toHaveAttribute('src', 'blob:shot-3')
    expect(conn.waiting).toHaveLength(4)
  })

  it('says why in plain words when the laptop cannot show its screen', async () => {
    const { conn } = setup()
    await act(async () =>
      conn.last.reject(new RequestError('desktop_locked', 'The laptop is locked.')),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('The laptop is locked.')
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('No picture yet')).toBeInTheDocument()
  })

  it('shows an error when the picture cannot be decoded', async () => {
    await ready()
    fireEvent.error(picture())
    expect(screen.getByRole('alert')).toHaveTextContent('The picture could not be shown')
  })

  it('zooms to twice the width and back', async () => {
    const { user } = await ready()
    expect(picture().style.width).toBe('100%')
    await user.click(screen.getByRole('button', { name: 'Zoom 2x' }))
    expect(picture().style.width).toBe('200%')
    expect(screen.getByRole('region', { name: 'Laptop screen' })).toHaveClass('desk-zoomed')
    expect(screen.getByRole('button', { name: 'Zoom 2x' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Zoom 2x' }))
    expect(picture().style.width).toBe('100%')
    expect(screen.getByRole('region', { name: 'Laptop screen' })).not.toHaveClass('desk-zoomed')
  })
})

describe('before there is a picture', () => {
  it('does nothing for a tap on the empty space', () => {
    const { conn, scheduler } = setup()
    tap(160, 90)
    expect(scheduler.pending).toHaveLength(0)
    expect(conn.waiting).toHaveLength(1)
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
    const { view } = await ready()
    view.unmount()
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
})

describe('click mode', () => {
  it('sends a click at the mapped point after the double-tap time, then refreshes', async () => {
    const { conn, scheduler } = await ready()
    tap(160, 90)
    expect(conn.waiting).toHaveLength(1)
    scheduler.fireMs(300)
    expect(conn.last.message).toEqual({
      t: 'input.mouse',
      re: 'r2',
      action: 'click',
      x: 800,
      y: 450,
    })
    await answerOk(conn)
    scheduler.fireMs(400)
    expect(conn.last.message).toEqual({ t: 'screen.get', re: 'r3' })
    await serve(conn)
    expect(picture()).toHaveAttribute('src', 'blob:shot-2')
  })

  it('sends one double click at the first point for two taps close together', async () => {
    const { conn, scheduler } = await ready()
    tap(160, 90)
    tap(162, 91)
    expect(scheduler.pending).toHaveLength(0)
    expect(conn.waiting).toHaveLength(2)
    expect(conn.last.message).toEqual({
      t: 'input.mouse',
      re: 'r2',
      action: 'double',
      x: 800,
      y: 450,
    })
  })

  it('sends two clicks for taps far apart', async () => {
    const { conn, scheduler } = await ready()
    tap(40, 40)
    tap(280, 150)
    scheduler.fireMs(300)
    expect(conn.waiting.map((entry) => entry.message)).toMatchObject([
      { t: 'screen.get' },
      { action: 'click', x: 1400, y: 750 },
    ])
    expect(scheduler.pending).toHaveLength(0)
  })

  it('does nothing for a swipe, which moves the zoomed picture, or for a tap outside it', async () => {
    const { conn, scheduler } = await ready()
    swipe(100, 100, 100, 160)
    tap(500, 90)
    tap(160, 200)
    expect(scheduler.pending).toHaveLength(0)
    expect(conn.waiting).toHaveLength(1)
  })

  it('does nothing when a finger is lifted that never came down, or the touch is cancelled', async () => {
    const { conn, scheduler } = await ready()
    fireEvent.pointerUp(view(), { clientX: 160, clientY: 90 })
    fireEvent.pointerDown(view(), { clientX: 160, clientY: 90 })
    fireEvent.pointerCancel(view())
    fireEvent.pointerUp(view(), { clientX: 160, clientY: 90 })
    expect(scheduler.pending).toHaveLength(0)
    expect(conn.waiting).toHaveLength(1)
  })

  it('shows what the laptop said when a click fails, and does not refresh', async () => {
    const { conn, scheduler } = await ready()
    tap(160, 90)
    scheduler.fireMs(300)
    await act(async () =>
      conn.last.reject(new RequestError('input_blocked', 'Windows blocked the input.')),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Windows blocked the input.')
    expect(scheduler.pending).toHaveLength(0)
  })

  it('shows a plain message when the connection is lost', async () => {
    const { conn, scheduler } = await ready()
    tap(160, 90)
    scheduler.fireMs(300)
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(screen.getByRole('alert')).toHaveTextContent('The laptop is not connected')
  })

  it('shows an error for an answer that is not ok', async () => {
    const { conn, scheduler } = await ready()
    tap(160, 90)
    scheduler.fireMs(300)
    await act(async () =>
      conn.last.resolve({ t: 'sys.info', re: 'r2', os: 'wsl', power: [], shells: [] }),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong')
  })

  it('allows the finger to pan the zoomed picture in click and right click modes only', async () => {
    const { user } = await ready()
    expect(view().style.touchAction).toBe('pan-x pan-y')
    await user.click(screen.getByRole('button', { name: 'Right click' }))
    expect(view().style.touchAction).toBe('pan-x pan-y')
    await user.click(screen.getByRole('button', { name: 'Drag' }))
    expect(view().style.touchAction).toBe('none')
    await user.click(screen.getByRole('button', { name: 'Scroll' }))
    expect(view().style.touchAction).toBe('none')
  })
})

describe('other modes', () => {
  it('right clicks at the tapped point at once', async () => {
    const { conn, user } = await ready()
    await user.click(screen.getByRole('button', { name: 'Right click' }))
    expect(screen.getByRole('button', { name: 'Right click' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    tap(160, 90)
    expect(conn.last.message).toEqual({
      t: 'input.mouse',
      re: 'r2',
      action: 'right',
      x: 800,
      y: 450,
    })
  })

  it('drags from where the finger went down to where it came up', async () => {
    const { conn, scheduler, user } = await ready()
    await user.click(screen.getByRole('button', { name: 'Drag' }))
    tap(160, 90)
    swipe(32, 18, 319, 179)
    expect(scheduler.pending).toHaveLength(0)
    expect(conn.waiting).toHaveLength(2)
    expect(conn.last.message).toEqual({
      t: 'input.drag',
      re: 'r2',
      x: 160,
      y: 90,
      toX: 1595,
      toY: 895,
    })
  })

  it('does not drag to a point outside the picture', async () => {
    const { conn, user } = await ready()
    await user.click(screen.getByRole('button', { name: 'Drag' }))
    swipe(32, 18, 400, 400)
    expect(conn.waiting).toHaveLength(1)
  })

  it('scrolls by the swipe length, a finger moving up being the wheel down', async () => {
    const { conn, user } = await ready()
    await user.click(screen.getByRole('button', { name: 'Scroll' }))
    swipe(160, 150, 160, 70)
    expect(conn.last.message).toEqual({ t: 'input.scroll', re: 'r2', x: 800, y: 750, steps: -2 })
    swipe(160, 20, 160, 100)
    expect(conn.last.message).toMatchObject({ t: 'input.scroll', x: 800, y: 100, steps: 2 })
  })

  it('does not scroll for a short swipe or one that starts outside the picture', async () => {
    const { conn, user } = await ready()
    await user.click(screen.getByRole('button', { name: 'Scroll' }))
    swipe(160, 90, 160, 100)
    swipe(500, 90, 500, 10)
    expect(conn.waiting).toHaveLength(1)
  })
})

describe('keys and text', () => {
  it('presses a key, with no modifier held', async () => {
    const { conn, user } = await ready()
    await user.click(screen.getByRole('button', { name: 'Enter' }))
    expect(conn.last.message).toEqual({ t: 'input.keys', re: 'r2', key: 'enter', mods: [] })
  })

  it('offers every key of the list', async () => {
    await ready()
    for (const name of [
      'Esc',
      'Tab',
      'Backspace',
      'Delete',
      'Up',
      'Down',
      'Left',
      'Right',
      'Home',
      'End',
      'Page Up',
      'Page Down',
      'Win key',
      'F1',
      'F2',
      'F3',
      'F4',
      'F5',
      'F6',
      'F7',
      'F8',
      'F9',
      'F10',
      'F11',
      'F12',
    ]) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }
  })

  it('holds a modifier until the next key goes out, then lets it go', async () => {
    const { conn, user } = await ready()
    await user.click(screen.getByRole('button', { name: 'Alt' }))
    expect(screen.getByRole('button', { name: 'Alt' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Tab' }))
    expect(conn.last.message).toEqual({ t: 'input.keys', re: 'r2', key: 'tab', mods: ['alt'] })
    expect(screen.getByRole('button', { name: 'Alt' })).toHaveAttribute('aria-pressed', 'false')
    await user.click(screen.getByRole('button', { name: 'Tab' }))
    expect(conn.last.message).toMatchObject({ mods: [] })
  })

  it('builds a combination from modifiers in a fixed order and a letter', async () => {
    const { conn, user } = await ready()
    await user.click(screen.getByRole('button', { name: 'Shift' }))
    await user.click(screen.getByRole('button', { name: 'Ctrl' }))
    expect(screen.getByRole('button', { name: 'Press Ctrl+Shift+C' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Press Ctrl+Shift+C' }))
    expect(conn.last.message).toEqual({
      t: 'input.keys',
      re: 'r2',
      key: 'c',
      mods: ['ctrl', 'shift'],
    })
    await user.selectOptions(screen.getByLabelText('Then this key'), '7')
    await user.click(screen.getByRole('button', { name: 'Press 7' }))
    expect(conn.last.message).toMatchObject({ key: '7', mods: [] })
  })

  it('takes a modifier back when it is tapped again', async () => {
    const { user } = await ready()
    await user.click(screen.getByRole('button', { name: 'Win' }))
    await user.click(screen.getByRole('button', { name: 'Ctrl' }))
    await user.click(screen.getByRole('button', { name: 'Win' }))
    expect(screen.getByRole('button', { name: 'Press Ctrl+C' })).toBeInTheDocument()
  })

  it('types text, says so and clears the field', async () => {
    const { conn, user } = await ready()
    expect(screen.getByRole('button', { name: 'Type' })).toBeDisabled()
    await user.type(screen.getByLabelText('Text to type'), 'a + b ^ c')
    await user.click(screen.getByRole('button', { name: 'Type' }))
    expect(conn.last.message).toEqual({ t: 'input.text', re: 'r2', text: 'a + b ^ c' })
    await answerOk(conn)
    expect(screen.getByRole('status')).toHaveTextContent('Typed on the laptop.')
    expect(screen.getByLabelText('Text to type')).toHaveValue('')
  })

  it('keeps the text when typing fails', async () => {
    const { conn, user } = await ready()
    await user.type(screen.getByLabelText('Text to type'), 'abc')
    await user.click(screen.getByRole('button', { name: 'Type' }))
    await act(async () => conn.last.reject(new RequestError('input_blocked', 'Blocked.')))
    expect(screen.getByLabelText('Text to type')).toHaveValue('abc')
    expect(screen.getByRole('alert')).toHaveTextContent('Blocked.')
  })

  it('refuses text over 4 KB without sending it', async () => {
    const { conn, user } = await ready()
    await user.click(screen.getByLabelText('Text to type'))
    await user.paste('é'.repeat(2049))
    await user.click(screen.getByRole('button', { name: 'Type' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Too long. The limit is 4 KB.')
    expect(conn.waiting).toHaveLength(1)
  })
})

describe('opening a path', () => {
  it.each([
    ['Documents', 'documents'],
    ['Downloads', 'downloads'],
    ['Desktop', 'desktop'],
    ['Home folder', 'home'],
  ])('opens the %s place', async (label, place) => {
    const { conn, user } = await ready()
    await user.click(screen.getByRole('button', { name: label }))
    expect(conn.last.message).toEqual({ t: 'open.place', re: 'r2', place })
    await answerOk(conn)
    expect(screen.getByRole('status')).toHaveTextContent('Opened on the laptop.')
  })

  it('opens a typed path, trimmed, and clears the field', async () => {
    const { conn, user } = await ready()
    expect(screen.getByRole('button', { name: 'Open path' })).toBeDisabled()
    await user.type(screen.getByLabelText('Path to open'), '  C:\\Users\\me\\My Files  ')
    await user.click(screen.getByRole('button', { name: 'Open path' }))
    expect(conn.last.message).toEqual({ t: 'open.path', re: 'r2', path: 'C:\\Users\\me\\My Files' })
    await answerOk(conn)
    expect(screen.getByLabelText('Path to open')).toHaveValue('')
  })

  it('keeps the path and shows what the laptop said when there is nothing there', async () => {
    const { conn, user } = await ready()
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
      const { conn, user } = await ready()
      await user.click(screen.getByLabelText('Path to open'))
      await user.paste(path)
      await user.click(screen.getByRole('button', { name: 'Open path' }))
      expect(screen.getByRole('alert')).toHaveTextContent('Give the whole path')
      expect(conn.waiting).toHaveLength(1)
    },
  )
})

describe('what the laptop did not list', () => {
  it('shows the screen alone, without modes, keys, text or open fields', async () => {
    const { conn, scheduler } = await ready({ canInput: false, canOpen: false })
    expect(screen.queryByRole('button', { name: 'Click' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Enter' })).toBeNull()
    expect(screen.queryByLabelText('Text to type')).toBeNull()
    expect(screen.queryByLabelText('Path to open')).toBeNull()
    tap(160, 90)
    swipe(0, 0, 100, 100)
    expect(scheduler.pending).toHaveLength(0)
    expect(conn.waiting).toHaveLength(1)
  })

  it('shows the open field without input, and the input without the open field', async () => {
    const first = await ready({ canInput: false })
    expect(screen.getByLabelText('Path to open')).toBeInTheDocument()
    expect(screen.queryByLabelText('Text to type')).toBeNull()
    first.view.unmount()
    await ready({ canOpen: false })
    expect(screen.getByLabelText('Text to type')).toBeInTheDocument()
    expect(screen.queryByLabelText('Path to open')).toBeNull()
  })
})

describe('unlocking the laptop', () => {
  it('shows no button unless the laptop listed unlock', async () => {
    await ready()
    expect(screen.queryByRole('button', { name: 'Unlock laptop' })).not.toBeInTheDocument()
  })

  it('asks the laptop to unlock, sends no PIN, and says so when it worked', async () => {
    const { conn, user, scheduler } = await ready({ canUnlock: true })
    await user.click(screen.getByRole('button', { name: 'Unlock laptop' }))
    expect(conn.last.message).toEqual({ t: 'desk.unlock', re: 'r2' })
    expect(screen.getByRole('button', { name: 'Unlocking' })).toBeDisabled()
    await answerOk(conn)
    expect(screen.getByRole('status')).toHaveTextContent('The laptop is unlocked.')
    expect(screen.getByRole('button', { name: 'Unlock laptop' })).toBeEnabled()
    scheduler.fireMs(400)
    expect(conn.last.message.t).toBe('screen.get')
  })

  it('shows what the laptop said when it refuses', async () => {
    const { conn, user } = await ready({ canUnlock: true })
    await user.click(screen.getByRole('button', { name: 'Unlock laptop' }))
    await act(async () =>
      conn.last.reject(
        new RequestError('forbidden', 'Only the owner device can unlock the laptop.'),
      ),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Only the owner device')
    expect(screen.getByRole('button', { name: 'Unlock laptop' })).toBeEnabled()
  })
})
