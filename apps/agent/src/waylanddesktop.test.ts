import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { asOutput, fakeJpeg } from '../test/jpeg.ts'
import type { Action, Geometry } from './desktop.ts'
import { createWaylandDesktop, waylandSteps } from './waylanddesktop.ts'

const env = { WAYLAND_DISPLAY: 'wayland-1', YDOTOOL_SOCKET: '/run/user/1000/.ydotool_socket' }
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
const geometry: Geometry = {
  width: 1600,
  height: 900,
  left: 0,
  top: 0,
  desktopWidth: 3200,
  desktopHeight: 1800,
}
const unlocked = [ok('c2'), ok('no')]

function rig() {
  const fake = new FakeRun()
  const waits: number[] = []
  const desktop = createWaylandDesktop({
    run: fake.run,
    wait: async (ms) => void waits.push(ms),
    env,
    uid: 1000,
  })
  return { fake, desktop, waits }
}
const toolCalls = (fake: FakeRun) =>
  fake.calls.filter((call) => call.file !== 'loginctl').map((call) => [call.file, ...call.args])

describe('Wayland capture', () => {
  it('takes one picture when the desktop is not wider than 1600', async () => {
    const { fake, desktop } = rig()
    fake.results.push(...unlocked, ok(asOutput(fakeJpeg(1440, 900))))
    expect(await desktop.capture()).toMatchObject({
      width: 1440,
      height: 900,
      left: 0,
      top: 0,
      desktopWidth: 1440,
      desktopHeight: 900,
    })
    expect(toolCalls(fake)).toEqual([['grim', '-s', '1', '-t', 'jpeg', '-q', '70', '-']])
    expect(fake.calls.at(-1)?.options).toMatchObject({ binary: true, env })
  })

  it('takes a second, scaled picture of a wider desktop', async () => {
    const { fake, desktop } = rig()
    fake.results.push(
      ...unlocked,
      ok(asOutput(fakeJpeg(3200, 1800, 900_000))),
      ok(asOutput(fakeJpeg(1600, 900))),
    )
    expect(await desktop.capture()).toMatchObject({
      width: 1600,
      height: 900,
      desktopWidth: 3200,
      desktopHeight: 1800,
    })
    expect(toolCalls(fake)).toEqual([
      ['grim', '-s', '1', '-t', 'jpeg', '-q', '70', '-'],
      ['grim', '-s', '0.5', '-t', 'jpeg', '-q', '70', '-'],
    ])
  })

  it('lowers the quality while the picture is too large', async () => {
    const { fake, desktop } = rig()
    fake.results.push(
      ...unlocked,
      ok(asOutput(fakeJpeg(1280, 720, 800_000))),
      ok(asOutput(fakeJpeg(1280, 720, 750_000))),
      ok(asOutput(fakeJpeg(1280, 720, 4000))),
    )
    expect((await desktop.capture()).jpeg).toHaveLength(4000)
    expect(toolCalls(fake).map((call) => `${call[2]}${call[6]}`)).toEqual(['170', '155', '140'])
  })

  it('fails when the lowest quality is still too large', async () => {
    const { fake, desktop } = rig()
    fake.results.push(...unlocked)
    fake.fallback = ok(asOutput(fakeJpeg(1280, 720, 800_000)))
    await expect(desktop.capture()).rejects.toMatchObject({ code: 'failed' })
    expect(toolCalls(fake)).toHaveLength(3)
  })

  it('fails when grim fails or prints no picture, and reports a locked session', async () => {
    const failing = rig()
    failing.fake.results.push(...unlocked, {
      code: 1,
      stdout: asOutput(fakeJpeg(10, 10)),
      stderr: '',
    })
    await expect(failing.desktop.capture()).rejects.toMatchObject({ code: 'failed' })
    const blocked = rig()
    blocked.fake.results.push(...unlocked, ok('compositor refused'))
    await expect(blocked.desktop.capture()).rejects.toMatchObject({ code: 'failed' })
    const locked = rig()
    locked.fake.results.push(ok('c2'), ok('yes'))
    await expect(locked.desktop.capture()).rejects.toMatchObject({ code: 'desktop_locked' })
    expect(toolCalls(locked.fake)).toEqual([])
  })
})

const mouse = (action: 'click' | 'right' | 'double' | 'move'): Action => ({
  t: 'input.mouse',
  re: 'r',
  action,
  x: 800,
  y: 450,
})
const move = ['mousemove', '--absolute', '-x', '1601', '-y', '901']
const keys = (key: string, mods: ('ctrl' | 'alt' | 'shift' | 'win')[] = []): Action => ({
  t: 'input.keys',
  re: 'r',
  key,
  mods,
})

describe('waylandSteps', () => {
  it.each([
    ['move', mouse('move'), [move]],
    ['click', mouse('click'), [move, ['click', '0xC0']]],
    ['right click', mouse('right'), [move, ['click', '0xC1']]],
    ['double click', mouse('double'), [move, ['click', '0xC0', '0xC0']]],
    [
      'scroll',
      { t: 'input.scroll', re: 'r', x: 800, y: 450, steps: -2 },
      [move, ['mousemove', '--wheel', '-x', '0', '-y', '-2']],
    ],
    ['text', { t: 'input.text', re: 'r', text: '--x $(y)\r\n' }, [['type', '--', '--x $(y)\n']]],
    [
      'letter chord',
      keys('c', ['ctrl', 'shift']),
      [['key', '29:1', '42:1', '46:1', '46:0', '42:0', '29:0']],
    ],
    ['digit', keys('0'), [['key', '11:1', '11:0']]],
    ['named key', keys('pagedown', ['alt']), [['key', '56:1', '109:1', '109:0', '56:0']]],
    ['super key', keys('win'), [['key', '125:1', '125:0']]],
    ['function key 1', keys('f1'), [['key', '59:1', '59:0']]],
    ['function key 10', keys('f10'), [['key', '68:1', '68:0']]],
    ['function key 12', keys('f12'), [['key', '88:1', '88:0']]],
  ] as [string, Action, (string[] | number)[]][])('%s', (_name, action, expected) => {
    expect(waylandSteps(action, geometry)).toEqual(expected)
  })

  it('plays a drag as a press, moves with pauses and a release', () => {
    const steps = waylandSteps(
      { t: 'input.drag', re: 'r', x: 0, y: 0, toX: 1599, toY: 899 },
      geometry,
    )
    expect(steps.slice(0, 3)).toEqual([
      ['mousemove', '--absolute', '-x', '1', '-y', '1'],
      ['click', '0x40'],
      60,
    ])
    expect(steps.at(-1)).toEqual(['click', '0x80'])
    expect(steps.at(-3)).toEqual(['mousemove', '--absolute', '-x', '3199', '-y', '1799'])
    expect(steps.filter((step) => step === 15)).toHaveLength(8)
  })

  it('needs a picture to aim at', () => {
    expect(() => waylandSteps(mouse('click'), undefined)).toThrow(
      expect.objectContaining({ code: 'no_screen' }),
    )
  })
})

describe('Wayland input', () => {
  it('runs ydotool for each step and waits between drag moves', async () => {
    const { fake, desktop, waits } = rig()
    await desktop.act({ t: 'input.drag', re: 'r', x: 0, y: 0, toX: 10, toY: 10 }, geometry)
    expect(toolCalls(fake)).toHaveLength(11)
    expect(toolCalls(fake)[1]).toEqual(['ydotool', 'click', '0x40'])
    expect(fake.calls.at(-1)?.options).toMatchObject({ env })
    expect(waits).toEqual([60, ...Array(8).fill(15)])
  })

  it('stops at the first failing step and reports a locked session', async () => {
    const failing = rig()
    failing.fake.results.push(...unlocked, ok(), { code: 1, stdout: '', stderr: 'no socket' })
    await expect(failing.desktop.act(mouse('click'), geometry)).rejects.toMatchObject({
      code: 'failed',
    })
    expect(toolCalls(failing.fake)).toHaveLength(2)
    const locked = rig()
    locked.fake.results.push(ok('c2'), ok('yes'))
    await expect(locked.desktop.act(mouse('click'), geometry)).rejects.toMatchObject({
      code: 'desktop_locked',
    })
  })
})
