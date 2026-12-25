import { describe, expect, it } from 'vitest'
import {
  type Action,
  type Click,
  type Geometry,
  planClick,
  type Shot,
  type WindowsDesktop,
} from './desktop.ts'
import { createFastDesktop } from './fastdesktop.ts'
import type { Worker } from './worker.ts'

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const whole = {
  ok: true,
  hash: 'h1',
  left: -1920,
  top: 0,
  desktopWidth: 3840,
  desktopHeight: 1080,
  areaLeft: -1920,
  areaTop: 0,
  areaWidth: 3840,
  areaHeight: 1080,
  width: 1600,
  height: 450,
  jpeg: JPEG.toString('base64'),
}
const second = { ...whole, areaLeft: 0, areaWidth: 1920, width: 1600, height: 900 }

const click: Action = { t: 'input.mouse', re: 'r', action: 'click', x: 1, y: 1 }
const geometry: Geometry = {
  width: 1600,
  height: 450,
  left: -1920,
  top: 0,
  desktopWidth: 3840,
  desktopHeight: 1080,
}

function setup(reply: unknown) {
  const requests: object[] = []
  const worker: Worker = {
    call: async (request) => {
      requests.push(request)
      return typeof reply === 'function' ? reply(request) : reply
    },
    close() {},
  }
  const taken: unknown[] = []
  const acted: unknown[] = []
  const fallback: WindowsDesktop = {
    capture: async (monitor) => {
      taken.push(monitor)
      return { jpeg: JPEG, ...geometry }
    },
    act: async (action) => void acted.push(action),
    click: async (click) => void acted.push(click),
  }
  return { desktop: createFastDesktop(worker, fallback), requests, taken, acted }
}

describe('capture through the worker', () => {
  it('takes the whole desktop, with no area', async () => {
    const { desktop, requests } = setup(whole)
    const shot = await desktop.capture()
    expect(requests).toEqual([{ op: 'capture', monitor: 0 }])
    expect(shot).toEqual({ jpeg: JPEG, ...geometry })
  })

  it('takes one monitor, and says which part of the desktop it shows', async () => {
    const { desktop, requests } = setup(second)
    const shot = await desktop.capture(2)
    expect(requests).toEqual([{ op: 'capture', monitor: 2 }])
    expect(shot.area).toEqual({ left: 0, top: 0, width: 1920, height: 1080 })
    expect(shot).toMatchObject({ left: -1920, desktopWidth: 3840, width: 1600, height: 900 })
  })

  it('uses the plain desktop when there is no worker, but not for one monitor', async () => {
    const { desktop, taken } = setup(undefined)
    expect((await desktop.capture()).width).toBe(1600)
    expect(taken).toEqual([undefined])
    await expect(desktop.capture(2)).rejects.toMatchObject({ code: 'failed' })
  })

  it.each([
    ['locked', 'desktop_locked'],
    ['nodesktop', 'no_desktop'],
    ['no_desktop', 'no_desktop'],
    ['no_monitor', 'no_monitor'],
    ['whatever', 'failed'],
  ])('turns the worker answer %s into %s', async (code, expected) => {
    const { desktop } = setup({ ok: false, code })
    await expect(desktop.capture()).rejects.toMatchObject({ code: expected })
  })

  it.each([
    ['a reply of the wrong shape', { ok: true, hash: 5 }],
    ['a picture that is not a JPEG', { ...whole, jpeg: Buffer.from('hello').toString('base64') }],
    ['an area outside the desktop', { ...second, areaLeft: 5000 }],
    ['an answer that says nothing changed', { ok: true, same: true, hash: 'h' }],
  ])('refuses %s', async (_name, reply) => {
    const { desktop } = setup(reply)
    await expect(desktop.capture(1)).rejects.toMatchObject({ code: 'failed' })
  })
})

describe('watching through the worker', () => {
  it('asks only for what changed since the last hash, at the given quality and size', async () => {
    const { desktop, requests } = setup(whole)
    const frame = await desktop.watch?.({ since: 'h0', quality: 55, maxWidth: 1280 })
    expect(requests).toEqual([
      { op: 'capture', monitor: 0, since: 'h0', quality: 55, maxWidth: 1280 },
    ])
    expect(frame).toMatchObject({ hash: 'h1', width: 1600 })
    expect((frame as Shot).jpeg).toEqual(JPEG)
  })

  it('answers same when the worker says nothing changed', async () => {
    const { desktop } = setup({ ok: true, same: true, hash: 'h0' })
    expect(await desktop.watch?.({ since: 'h0', quality: 70, maxWidth: 1600 })).toEqual({
      same: true,
      hash: 'h0',
    })
  })

  it('carries the monitor and its area', async () => {
    const { desktop, requests } = setup(second)
    const frame = await desktop.watch?.({ monitor: 2, quality: 70, maxWidth: 1600 })
    expect(requests).toEqual([{ op: 'capture', monitor: 2, quality: 70, maxWidth: 1600 }])
    expect((frame as Shot).area).toEqual({ left: 0, top: 0, width: 1920, height: 1080 })
  })

  it('turns to whole pictures and a hash of their bytes when there is no worker', async () => {
    const { desktop, taken } = setup(undefined)
    const first = await desktop.watch?.({ quality: 70, maxWidth: 1600 })
    expect(first).toMatchObject({ width: 1600 })
    const hash = (first as { hash: string }).hash
    expect(await desktop.watch?.({ since: hash, quality: 70, maxWidth: 1600 })).toEqual({
      same: true,
      hash,
    })
    expect(taken).toHaveLength(2)
    await expect(
      desktop.watch?.({ monitor: 2, quality: 70, maxWidth: 1600 }),
    ).rejects.toMatchObject({
      code: 'failed',
    })
  })

  it('turns a refusal into its error', async () => {
    const { desktop } = setup({ ok: false, code: 'locked' })
    await expect(desktop.watch?.({ quality: 70, maxWidth: 1600 })).rejects.toMatchObject({
      code: 'desktop_locked',
    })
  })

  it('refuses a reply of the wrong shape', async () => {
    const { desktop } = setup({ nope: 1 })
    await expect(desktop.watch?.({ quality: 70, maxWidth: 1600 })).rejects.toMatchObject({
      code: 'failed',
    })
  })
})

describe('monitors through the worker', () => {
  const monitor = { id: 1, left: 0, top: 0, width: 1920, height: 1080, primary: true, dpi: 96 }

  it('lists them', async () => {
    const { desktop, requests } = setup({ ok: true, monitors: [monitor] })
    expect(await desktop.monitors?.()).toEqual([monitor])
    expect(requests).toEqual([{ op: 'monitors' }])
  })

  it('fails without a worker, on a refusal and on a bad list', async () => {
    await expect(setup(undefined).desktop.monitors?.()).rejects.toMatchObject({ code: 'failed' })
    await expect(
      setup({ ok: false, code: 'no_desktop' }).desktop.monitors?.(),
    ).rejects.toMatchObject({
      code: 'no_desktop',
    })
    await expect(setup({ ok: true, monitors: [] }).desktop.monitors?.()).rejects.toMatchObject({
      code: 'failed',
    })
  })
})

describe('asking the worker about the foreground window', () => {
  it('says yes for a Linux window', async () => {
    const { desktop, requests } = setup({ ok: true, linux: true })
    expect(await desktop.front?.()).toBe(true)
    expect(requests).toEqual([{ op: 'front' }])
  })

  it.each([
    ['another window', { ok: true, linux: false }],
    ['there is no worker', undefined],
    ['a locked desktop', { ok: false, code: 'locked' }],
    ['a reply of the wrong shape', { ok: true }],
  ])('says no for %s', async (_name, reply) => {
    expect(await setup(reply).desktop.front?.()).toBe(false)
  })
})

describe('input through the worker', () => {
  it('plays the operations', async () => {
    const { desktop, requests, acted } = setup({ ok: true })
    await desktop.act(click, geometry)
    expect(requests).toEqual([{ op: 'input', ops: [0, 61, 218, 1, 2, 0, 1, 4, 0] }])
    expect(acted).toEqual([])
  })

  it('uses the plain desktop when there is no worker', async () => {
    const { desktop, acted } = setup(undefined)
    await desktop.act(click, geometry)
    expect(acted).toEqual([click])
  })

  const held: Click = { t: 'input.click', re: 'c', action: 'click', x: 1, y: 1, mods: ['shift'] }

  it('clicks with a key held through the worker, or through the plain desktop without one', async () => {
    const { desktop, requests, acted } = setup({ ok: true })
    await desktop.click(held, geometry)
    expect(requests).toEqual([{ op: 'input', ops: planClick(held, geometry) }])
    const plain = setup(undefined)
    await plain.desktop.click(held, geometry)
    expect(plain.acted).toEqual([held])
    expect(acted).toEqual([])
  })

  it('says why a click with a key held was refused', async () => {
    const { desktop } = setup({ ok: false, code: 'locked' })
    await expect(desktop.click(held, geometry)).rejects.toMatchObject({ code: 'desktop_locked' })
  })

  it('refuses a point outside the picture before asking anything', async () => {
    const { desktop, requests } = setup({ ok: true })
    await expect(desktop.act({ ...click, x: 5000 }, geometry)).rejects.toMatchObject({
      code: 'out_of_range',
    })
    expect(requests).toEqual([])
  })

  it.each([
    ['blocked', 'input_blocked'],
    ['locked', 'desktop_locked'],
    ['nodesktop', 'no_desktop'],
    ['bad_request', 'failed'],
  ])('turns the worker answer %s into %s', async (code, expected) => {
    const { desktop } = setup({ ok: false, code })
    await expect(desktop.act(click, geometry)).rejects.toMatchObject({ code: expected })
  })

  it('refuses a reply of the wrong shape', async () => {
    const { desktop } = setup('ok')
    await expect(desktop.act(click, geometry)).rejects.toMatchObject({ code: 'failed' })
  })
})
