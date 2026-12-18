import { type AgentMessage, type PhoneMessage, toBase64Url } from '@copy-pasta/protocol'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { RequestError } from '../net/connection.ts'
import { ScreenTab } from './ScreenTab.tsx'

const revoked: string[] = []
let made = 0
let pageState: 'visible' | 'hidden' = 'visible'
beforeEach(() => {
  made = 0
  revoked.length = 0
  pageState = 'visible'
  localStorage.clear()
  URL.createObjectURL = () => `blob:frame-${++made}`
  URL.revokeObjectURL = (url) => {
    revoked.push(url)
  }
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => pageState })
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

const MONITORS = [
  { id: 1, left: 0, top: 0, width: 1920, height: 1080, primary: true, dpi: 96 },
  { id: 2, left: -1920, top: 0, width: 1920, height: 1080, primary: false, dpi: 144 },
]
const JPEG = toBase64Url(new Uint8Array([0xff, 0xd8, 0xff]))

type Options = { visible?: boolean; canMonitors?: boolean; canLive?: boolean }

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
    canMonitors: false,
    canLive: false,
    ...options,
  }
  const view = render(<ScreenTab {...props} />)
  return {
    conn,
    scheduler,
    view,
    user: userEvent.setup(),
    show: (next: Options) => view.rerender(<ScreenTab {...props} {...next} />),
  }
}

const asked = (conn: FakeConnection) => conn.waiting.map((entry) => entry.message)
const kinds = (conn: FakeConnection) => asked(conn).map((message) => message.t)

// Answers the oldest request of a kind that has no answer yet.
const answered = new WeakMap<object, Set<unknown>>()
async function answer(
  conn: FakeConnection,
  t: PhoneMessage['t'],
  make: (re: string) => AgentMessage,
) {
  const done = answered.get(conn) ?? new Set()
  answered.set(conn, done)
  const entry = conn.waiting.find((waiting) => waiting.message.t === t && !done.has(waiting))
  if (!entry || !('re' in entry.message)) throw new Error(`no ${t} to answer`)
  done.add(entry)
  const re = entry.message.re
  await act(async () => entry.resolve(make(re)))
}
const image = (re: string): AgentMessage => ({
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
async function shot(conn: FakeConnection) {
  const entry = conn.waiting.findLast(
    (waiting) => waiting.message.t === 'screen.get' || waiting.message.t === 'mon.shot',
  )
  if (!entry || !('re' in entry.message)) throw new Error('no picture request')
  const re = entry.message.re
  await act(async () => {
    conn.emit({ t: 'screen.part', shot: re, index: 0, data: JPEG })
    entry.resolve(image(re))
  })
}
const monitors = (conn: FakeConnection) =>
  answer(conn, 'mon.get', (re) => ({ t: 'mon.list', re, monitors: MONITORS }))
const ok = (conn: FakeConnection, t: PhoneMessage['t']) =>
  answer(conn, t, (re) => ({ t: 'ok', re }))

async function frame(conn: FakeConnection, n: number, width = 800) {
  await act(async () => {
    conn.emit({ t: 'live.part', frame: n, index: 0, data: JPEG })
    conn.emit({ t: 'live.image', frame: n, parts: 1, bytes: 3, width, height: 450 })
  })
}
const picture = () => screen.getByRole('img', { name: 'The laptop screen' })
const acks = (conn: FakeConnection) => conn.sent.filter((message) => message.t === 'live.ack')
const hide = (state: 'visible' | 'hidden') => {
  pageState = state
  act(() => void document.dispatchEvent(new Event('visibilitychange')))
}

describe('choosing a monitor', () => {
  async function ready() {
    const rig = setup({ canMonitors: true })
    expect(kinds(rig.conn)).toEqual(['mon.get'])
    await monitors(rig.conn)
    return rig
  }

  it('asks for the list first, then shows the whole desktop with buttons for each monitor', async () => {
    const { conn } = await ready()
    expect(kinds(conn)).toEqual(['mon.get', 'screen.get'])
    await shot(conn)
    const group = screen.getByRole('group', { name: 'Monitor' })
    expect(group.querySelectorAll('button')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Monitor 1, the main one' })).toHaveTextContent('1')
    expect(screen.getByRole('button', { name: 'Monitor 2' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('takes a picture of the monitor that was picked, and remembers it for this laptop', async () => {
    const { conn, user } = await ready()
    await shot(conn)
    await user.click(screen.getByRole('button', { name: 'Monitor 2' }))
    expect(asked(conn).at(-1)).toMatchObject({ t: 'mon.shot', monitor: 2 })
    expect(screen.getByRole('button', { name: 'Monitor 2' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(localStorage.getItem('copy-pasta:monitor:LAPTOP')).toBe('2')
    await shot(conn)
    await user.click(screen.getByRole('button', { name: 'All' }))
    expect(asked(conn).at(-1)).toMatchObject({ t: 'screen.get' })
    expect(localStorage.getItem('copy-pasta:monitor:LAPTOP')).toBeNull()
  })

  it('puts the pointer back in the middle of the new picture', async () => {
    const { conn, user } = await ready()
    await shot(conn)
    const pointer = () => document.querySelector('.desk-pointer') as HTMLElement
    const pad = screen.getByRole('region', { name: 'Laptop screen' })
    const finger = (type: 'Down' | 'Move' | 'Up', x: number) =>
      fireEvent[`pointer${type}`](pad, {
        pointerId: 1,
        clientX: x,
        clientY: 50,
        pointerType: 'touch',
      })
    finger('Down', 10)
    finger('Move', 60)
    finger('Move', 120)
    finger('Up', 120)
    expect(pointer().style.left).not.toBe('50%')
    await user.click(screen.getByRole('button', { name: 'Monitor 2' }))
    await shot(conn)
    expect(pointer().style.left).toBe('50%')
    expect(pointer().style.top).toBe('50%')
  })

  it('starts with the monitor it remembers', async () => {
    localStorage.setItem('copy-pasta:monitor:LAPTOP', '2')
    const { conn } = await ready()
    expect(asked(conn).at(-1)).toMatchObject({ t: 'mon.shot', monitor: 2 })
    expect(screen.getByRole('button', { name: 'Monitor 2' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('does not use a choice that another laptop made, or a monitor that is gone', async () => {
    localStorage.setItem('copy-pasta:monitor:OTHER', '2')
    localStorage.setItem('copy-pasta:monitor:LAPTOP', '5')
    const { conn } = await ready()
    expect(asked(conn).at(-1)).toMatchObject({ t: 'screen.get' })
  })

  it('shows no buttons for a laptop with one monitor, or when the list cannot be had', async () => {
    const one = setup({ canMonitors: true })
    await answer(one.conn, 'mon.get', (re) => ({
      t: 'mon.list',
      re,
      monitors: [MONITORS[0] as never],
    }))
    expect(asked(one.conn).at(-1)).toMatchObject({ t: 'screen.get' })
    expect(screen.queryByRole('group', { name: 'Monitor' })).toBeNull()
    const failing = setup({ canMonitors: true })
    await act(async () => failing.conn.last.reject(new RequestError('failed', 'no')))
    expect(asked(failing.conn).at(-1)).toMatchObject({ t: 'screen.get' })
    const odd = setup({ canMonitors: true })
    await act(async () => odd.conn.last.resolve({ t: 'ok', re: 'x' }))
    expect(asked(odd.conn).at(-1)).toMatchObject({ t: 'screen.get' })
  })

  it('does not start when the tab left before the list came', async () => {
    const { conn, show } = setup({ canMonitors: true })
    show({ visible: false })
    await monitors(conn)
    expect(kinds(conn)).toEqual(['mon.get'])
  })

  it('asks for nothing about monitors from a laptop that does not list them', () => {
    const { conn } = setup()
    expect(kinds(conn)).toEqual(['screen.get'])
  })
})

describe('the live view', () => {
  async function live(options: Options = {}) {
    const rig = setup({ canLive: true, ...options })
    await shot(rig.conn)
    return rig
  }

  it('asks for the live view while the tab is on screen and shows what comes', async () => {
    const { conn } = await live()
    expect(kinds(conn)).toEqual(['screen.get', 'live.start'])
    expect(asked(conn)[1]).toMatchObject({ monitor: null })
    await ok(conn, 'live.start')
    await frame(conn, 1)
    expect(picture()).toHaveAttribute('src', 'blob:frame-2')
    expect(picture()).toHaveAttribute('width', '800')
  })

  it('acknowledges a frame once the picture is drawn, once, and frees the one it replaces', async () => {
    const { conn } = await live()
    await frame(conn, 1)
    expect(acks(conn)).toEqual([])
    fireEvent.load(picture())
    fireEvent.load(picture())
    expect(acks(conn)).toEqual([{ t: 'live.ack', frame: 1 }])
    await frame(conn, 2)
    expect(revoked).toContain('blob:frame-2')
    fireEvent.load(picture())
    expect(acks(conn)).toHaveLength(2)
    expect(acks(conn)[1]).toEqual({ t: 'live.ack', frame: 2 })
  })

  it('acknowledges frame 1 of a new live view, which is numbered again from 1', async () => {
    const { conn, user } = await live()
    await frame(conn, 1)
    fireEvent.load(picture())
    await user.click(screen.getByRole('button', { name: 'Live' }))
    await user.click(screen.getByRole('button', { name: 'Live' }))
    await frame(conn, 1)
    fireEvent.load(picture())
    expect(acks(conn)).toEqual([
      { t: 'live.ack', frame: 1 },
      { t: 'live.ack', frame: 1 },
    ])
  })

  it('acknowledges a frame that cannot be drawn too, so the laptop does not wait', async () => {
    const { conn } = await live()
    await frame(conn, 1)
    fireEvent.error(picture())
    expect(acks(conn)).toEqual([{ t: 'live.ack', frame: 1 }])
    expect(screen.getByRole('alert')).toHaveTextContent('could not be shown')
  })

  it('does not acknowledge a plain picture', async () => {
    const { conn } = await live()
    fireEvent.load(picture())
    expect(acks(conn)).toEqual([])
  })

  it('shows only the newest frame, and answers a frame that is unfinished without showing it', async () => {
    const { conn } = await live()
    await act(async () => {
      conn.emit({ t: 'live.part', frame: 1, index: 0, data: JPEG })
      conn.emit({ t: 'live.part', frame: 2, index: 0, data: JPEG })
      conn.emit({ t: 'live.image', frame: 2, parts: 1, bytes: 3, width: 800, height: 450 })
    })
    expect(picture()).toHaveAttribute('src', 'blob:frame-2')
    await act(async () => {
      conn.emit({ t: 'live.image', frame: 1, parts: 1, bytes: 3, width: 800, height: 450 })
    })
    expect(acks(conn)).toEqual([{ t: 'live.ack', frame: 1 }])
    expect(picture()).toHaveAttribute('src', 'blob:frame-2')
  })

  it('puts a frame of several parts together', async () => {
    const { conn } = await live()
    await act(async () => {
      conn.emit({ t: 'live.part', frame: 1, index: 0, data: JPEG })
      conn.emit({ t: 'live.part', frame: 1, index: 1, data: JPEG })
      conn.emit({ t: 'live.image', frame: 1, parts: 2, bytes: 6, width: 800, height: 450 })
    })
    expect(picture()).toHaveAttribute('src', 'blob:frame-2')
  })

  it('answers a frame that has no parts at all', async () => {
    const { conn } = await live()
    await act(async () => {
      conn.emit({ t: 'live.image', frame: 4, parts: 1, bytes: 3, width: 800, height: 450 })
    })
    expect(acks(conn)).toEqual([{ t: 'live.ack', frame: 4 }])
  })

  it('does not take a new picture after a click, since the live view shows the result', async () => {
    const { conn, scheduler } = await live()
    await frame(conn, 1)
    fireEvent.pointerDown(screen.getByRole('region', { name: 'Laptop screen' }), {
      clientX: 160,
      clientY: 90,
    })
    fireEvent.pointerUp(screen.getByRole('region', { name: 'Laptop screen' }), {
      clientX: 160,
      clientY: 90,
    })
    scheduler.fireMs(300)
    await act(async () => conn.last.resolve({ t: 'ok', re: 'x' }))
    expect(scheduler.pending).toHaveLength(0)
  })

  it('stops when the tab leaves the screen, and starts again when it comes back', async () => {
    const { conn, show } = await live()
    show({ visible: false })
    expect(asked(conn).at(-1)).toMatchObject({ t: 'live.stop' })
    show({ visible: true })
    expect(kinds(conn).slice(-2)).toEqual(['screen.get', 'live.start'])
    expect(kinds(conn).filter((t) => t === 'live.start')).toHaveLength(2)
  })

  it('stops while the page is hidden, and starts again when it is shown', async () => {
    const { conn } = await live()
    hide('hidden')
    expect(asked(conn).at(-1)).toMatchObject({ t: 'live.stop' })
    hide('visible')
    expect(asked(conn).at(-1)).toMatchObject({ t: 'live.start' })
  })

  it('ignores frames after it stopped', async () => {
    const { conn, show } = await live()
    show({ visible: false })
    await frame(conn, 1)
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('has a Live button that turns it off and on', async () => {
    const { conn, user } = await live()
    const button = screen.getByRole('button', { name: 'Live' })
    expect(button).toHaveAttribute('aria-pressed', 'true')
    await user.click(button)
    expect(button).toHaveAttribute('aria-pressed', 'false')
    expect(asked(conn).at(-1)).toMatchObject({ t: 'live.stop' })
    await user.click(button)
    expect(asked(conn).at(-1)).toMatchObject({ t: 'live.start' })
  })

  it('has no Live button for a laptop without the feature, and asks nothing', () => {
    const { conn } = setup()
    expect(screen.queryByRole('button', { name: 'Live' })).toBeNull()
    expect(kinds(conn)).toEqual(['screen.get'])
  })

  it.each([
    ['idle', 'did not answer'],
    ['desktop_locked', 'laptop is locked'],
    ['no_desktop', 'no desktop'],
    ['no_monitor', 'not there any more'],
    ['something_new', 'Refresh to see the screen'],
  ])('says why the laptop ended it: %s', async (reason, words) => {
    const { conn } = await live()
    await act(async () => conn.emit({ t: 'live.end', reason }))
    expect(screen.getByRole('alert')).toHaveTextContent(words)
    expect(screen.getByRole('button', { name: 'Live' })).toHaveAttribute('aria-pressed', 'false')
    expect(asked(conn).at(-1)).toMatchObject({ t: 'live.stop' })
  })

  it('says so when the laptop will not start it', async () => {
    const { conn } = await live()
    const start = conn.waiting.find((entry) => entry.message.t === 'live.start')
    await act(async () =>
      start?.reject(new RequestError('unsupported', 'this laptop cannot do that')),
    )
    expect(screen.getByRole('alert')).toHaveTextContent('this laptop cannot do that')
    expect(screen.getByRole('button', { name: 'Live' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('moves to another monitor without stopping', async () => {
    const { conn, user } = setup({ canLive: true, canMonitors: true })
    await monitors(conn)
    await shot(conn)
    expect(asked(conn).at(-1)).toMatchObject({ t: 'live.start', monitor: null })
    await user.click(screen.getByRole('button', { name: 'Monitor 2' }))
    expect(asked(conn).at(-1)).toMatchObject({ t: 'live.start', monitor: 2 })
    expect(kinds(conn)).not.toContain('live.stop')
    expect(kinds(conn).filter((t) => t === 'screen.get' || t === 'mon.shot')).toHaveLength(1)
  })

  it('says so when the laptop will not move to the other monitor', async () => {
    const { conn, user } = setup({ canLive: true, canMonitors: true })
    await monitors(conn)
    await shot(conn)
    await user.click(screen.getByRole('button', { name: 'Monitor 2' }))
    await act(async () => conn.last.reject(new RequestError('no_monitor', 'That monitor is gone.')))
    expect(screen.getByRole('alert')).toHaveTextContent('That monitor is gone.')
  })

  it('starts on the monitor it remembers, after the list is known', async () => {
    localStorage.setItem('copy-pasta:monitor:LAPTOP', '2')
    const { conn } = setup({ canLive: true, canMonitors: true })
    expect(kinds(conn)).toEqual(['mon.get'])
    await monitors(conn)
    expect(asked(conn).filter((message) => message.t === 'live.start')).toEqual([
      expect.objectContaining({ monitor: 2 }),
    ])
  })

  it('ends the stream when the phone leaves, even if the laptop is gone', async () => {
    const { conn, view } = await live()
    view.unmount()
    expect(asked(conn).at(-1)).toMatchObject({ t: 'live.stop' })
    await act(async () => conn.last.reject(new Error('gone')))
  })
})
