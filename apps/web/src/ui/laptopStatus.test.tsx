import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import { ConnectionLostError } from '../net/connection.ts'
import { describeStatus, useLaptopStatus } from './laptopStatus.ts'

describe('describeStatus', () => {
  it.each([
    [
      { battery: { percent: 34, charging: true }, uptime: 2 * 86400 + 5 },
      '34% · charging · up 2 d',
    ],
    [{ battery: { percent: 80, charging: false }, uptime: 3 * 3600 + 59 }, '80% · up 3 h'],
    [{ battery: null, uptime: 86399 }, 'up 23 h'],
    [{ battery: null, uptime: 3599 }, 'up 59 min'],
    [{ battery: null, uptime: 10 }, 'up 1 min'],
    [{ battery: null, uptime: 0 }, 'up 1 min'],
    [{ battery: { percent: 0, charging: false }, uptime: 86400 }, '0% · up 1 d'],
  ])('describes %j as %s', (info, text) => {
    expect(describeStatus(info)).toBe(text)
  })
})

const reply = (uptime: number) =>
  ({
    t: 'status.info',
    re: 'r1',
    uptime,
    battery: { percent: 50, charging: false },
  }) as const

function setup(listed = true, connected = true) {
  const conn = new FakeConnection()
  const scheduler = new FakeScheduler()
  const view = renderHook(
    (props: { listed: boolean; connected: boolean }) =>
      useLaptopStatus(conn, props.listed, props.connected, scheduler.schedule),
    { initialProps: { listed, connected } },
  )
  return { conn, scheduler, view }
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

afterEach(() => setVisibility('visible'))

describe('useLaptopStatus', () => {
  it('asks at once and shows the answer', async () => {
    const { conn, view } = setup()
    expect(conn.waiting).toHaveLength(1)
    expect(conn.last.message).toEqual({ t: 'status.get', re: 'r1' })
    expect(view.result.current).toBeUndefined()
    await act(async () => conn.last.resolve(reply(100)))
    expect(view.result.current).toEqual({ battery: { percent: 50, charging: false }, uptime: 100 })
  })

  it('asks again every 60 seconds', async () => {
    const { conn, scheduler } = setup()
    await act(async () => conn.last.resolve(reply(100)))
    expect(scheduler.pending.map((job) => job.ms)).toEqual([60_000])
    await act(async () => scheduler.fireMs(60_000))
    expect(conn.waiting).toHaveLength(2)
  })

  it('never asks when the laptop did not list status', () => {
    const { conn, scheduler } = setup(false, true)
    expect(conn.waiting).toHaveLength(0)
    expect(scheduler.jobs).toHaveLength(0)
  })

  it('never asks while the phone is not connected', () => {
    const { conn } = setup(true, false)
    expect(conn.waiting).toHaveLength(0)
  })

  it('stops while hidden and asks at once when visible again', async () => {
    const { conn, scheduler } = setup()
    await act(async () => conn.last.resolve(reply(100)))
    act(() => setVisibility('hidden'))
    expect(scheduler.pending).toHaveLength(0)
    expect(conn.waiting).toHaveLength(1)
    act(() => setVisibility('visible'))
    expect(conn.waiting).toHaveLength(2)
  })

  it('clears what it shows when the phone locks, and stops asking', async () => {
    const { conn, scheduler, view } = setup()
    await act(async () => conn.last.resolve(reply(100)))
    view.rerender({ listed: true, connected: false })
    expect(view.result.current).toBeUndefined()
    expect(scheduler.pending).toHaveLength(0)
  })

  it('keeps the last answer and tries again when a request fails', async () => {
    const { conn, scheduler, view } = setup()
    await act(async () => conn.last.resolve(reply(100)))
    await act(async () => scheduler.fireMs(60_000))
    await act(async () => conn.last.reject(new ConnectionLostError()))
    expect(view.result.current?.uptime).toBe(100)
    expect(scheduler.pending.map((job) => job.ms)).toEqual([60_000])
  })

  it('ignores an answer that is not a status', async () => {
    const { conn, view } = setup()
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r1' }))
    expect(view.result.current).toBeUndefined()
  })

  it('ignores an answer that arrives after it stopped', async () => {
    const { conn, scheduler, view } = setup()
    view.unmount()
    await act(async () => conn.last.resolve(reply(100)))
    expect(scheduler.jobs).toHaveLength(0)
  })
})
