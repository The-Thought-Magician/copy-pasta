import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { asOutput, fakeJpeg } from '../test/jpeg.ts'
import type { Action, Geometry } from './desktop.ts'
import { createX11Desktop, x11Args } from './x11desktop.ts'

const env = { DISPLAY: ':0' }
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
const geometry: Geometry = {
  width: 1600,
  height: 900,
  left: 0,
  top: 0,
  desktopWidth: 3200,
  desktopHeight: 1800,
}
const unlocked = [ok('c2\n'), ok('no\n')]

function rig() {
  const fake = new FakeRun()
  const desktop = createX11Desktop({ run: fake.run, env, uid: 1000 })
  return { fake, desktop }
}
const toolCalls = (fake: FakeRun) =>
  fake.calls.filter((call) => call.file !== 'loginctl').map((call) => [call.file, ...call.args])

describe('X11 capture', () => {
  it('scales the desktop to 1600 pixels and keeps the geometry', async () => {
    const { fake, desktop } = rig()
    fake.results.push(...unlocked, ok('3840 2160\n'), ok(asOutput(fakeJpeg(1600, 900))))
    const shot = await desktop.capture()
    expect(shot).toMatchObject({
      width: 1600,
      height: 900,
      left: 0,
      top: 0,
      desktopWidth: 3840,
      desktopHeight: 2160,
    })
    expect(shot.jpeg).toEqual(fakeJpeg(1600, 900))
    expect(toolCalls(fake)).toEqual([
      ['xdotool', 'getdisplaygeometry'],
      ['import', '-window', 'root', '-resize', '1600x900!', '-quality', '70', 'jpeg:-'],
    ])
    const grab = fake.calls.at(-1)
    expect(grab?.options).toMatchObject({ binary: true, maxOutput: 700_001, env })
  })

  it('keeps a small desktop at its size', async () => {
    const { fake, desktop } = rig()
    fake.results.push(...unlocked, ok('1280 720'), ok(asOutput(fakeJpeg(1280, 720))))
    expect(await desktop.capture()).toMatchObject({ width: 1280, height: 720 })
    expect(toolCalls(fake)[1]).toContain('1280x720!')
  })

  it('lowers the quality until the picture is small enough', async () => {
    const { fake, desktop } = rig()
    fake.results.push(
      ...unlocked,
      ok('1920 1080'),
      ok(asOutput(fakeJpeg(1600, 900, 700_001))),
      ok(asOutput(fakeJpeg(1600, 900, 700_001))),
      ok(asOutput(fakeJpeg(1600, 900, 5000))),
    )
    expect((await desktop.capture()).jpeg).toHaveLength(5000)
    const qualities = toolCalls(fake)
      .filter(([file]) => file === 'import')
      .map((call) => call[6])
    expect(qualities).toEqual(['70', '55', '40'])
  })

  it('fails when the picture is still too large at the lowest quality', async () => {
    const { fake, desktop } = rig()
    fake.results.push(...unlocked, ok('1920 1080'))
    fake.fallback = ok(asOutput(fakeJpeg(1600, 900, 700_001)))
    await expect(desktop.capture()).rejects.toMatchObject({ code: 'failed' })
  })

  it('reports a locked session', async () => {
    const { fake, desktop } = rig()
    fake.results.push(ok('c2'), ok('yes'))
    await expect(desktop.capture()).rejects.toMatchObject({ code: 'desktop_locked' })
    expect(toolCalls(fake)).toEqual([])
  })

  it.each([
    ['a failing xdotool', [ok('1 2'), ok('')], { code: 1, stdout: '1920 1080', stderr: '' }],
    ['an odd geometry', [], ok('1920x1080')],
  ])('fails on %s', async (_name, _before, geometryResult) => {
    const { fake, desktop } = rig()
    fake.results.push(...unlocked, geometryResult)
    await expect(desktop.capture()).rejects.toMatchObject({ code: 'failed' })
  })

  it('fails when import fails or prints no picture', async () => {
    const failing = rig()
    failing.fake.results.push(...unlocked, ok('1920 1080'), { code: 1, stdout: '', stderr: 'x' })
    await expect(failing.desktop.capture()).rejects.toMatchObject({ code: 'failed' })
    const empty = rig()
    empty.fake.results.push(...unlocked, ok('1920 1080'), ok('not a picture'))
    await expect(empty.desktop.capture()).rejects.toMatchObject({ code: 'failed' })
  })
})

const mouse = (action: 'click' | 'right' | 'double' | 'move', x = 800, y = 450): Action => ({
  t: 'input.mouse',
  re: 'r',
  action,
  x,
  y,
})

describe('x11Args', () => {
  it.each([
    ['move', mouse('move'), ['mousemove', '1601', '901']],
    ['click', mouse('click'), ['mousemove', '1601', '901', 'click', '1']],
    ['right click', mouse('right'), ['mousemove', '1601', '901', 'click', '3']],
    [
      'double click',
      mouse('double'),
      ['mousemove', '1601', '901', 'click', '--repeat', '2', '--delay', '60', '1'],
    ],
    [
      'scroll up',
      { t: 'input.scroll', re: 'r', x: 0, y: 0, steps: 3 },
      ['mousemove', '1', '1', 'click', '--repeat', '3', '4'],
    ],
    [
      'scroll down',
      { t: 'input.scroll', re: 'r', x: 0, y: 0, steps: -2 },
      ['mousemove', '1', '1', 'click', '--repeat', '2', '5'],
    ],
    [
      'text',
      { t: 'input.text', re: 'r', text: '-rf "$HOME"; `x`\r\nline' },
      ['type', '--', '-rf "$HOME"; `x`\nline'],
    ],
    [
      'key with modifiers',
      { t: 'input.keys', re: 'r', key: 'c', mods: ['ctrl', 'shift'] },
      ['key', '--', 'Control_L+Shift_L+c'],
    ],
    ['named key', { t: 'input.keys', re: 'r', key: 'pagedown', mods: [] }, ['key', '--', 'Next']],
    [
      'function key',
      { t: 'input.keys', re: 'r', key: 'f5', mods: ['alt'] },
      ['key', '--', 'Alt_L+F5'],
    ],
    [
      'super key',
      { t: 'input.keys', re: 'r', key: 'e', mods: ['win'] },
      ['key', '--', 'Super_L+e'],
    ],
  ] as [string, Action, string[]][])('%s', (_name, action, expected) => {
    expect(x11Args(action, geometry)).toEqual(expected)
  })

  it('plays a drag as one chain', () => {
    const args = x11Args({ t: 'input.drag', re: 'r', x: 0, y: 0, toX: 1599, toY: 899 }, geometry)
    expect(args.slice(0, 8)).toEqual([
      'mousemove',
      '1',
      '1',
      'mousedown',
      '1',
      'sleep',
      '0.06',
      'mousemove',
    ])
    expect(args.slice(-7)).toEqual(['mousemove', '3199', '1799', 'sleep', '0.015', 'mouseup', '1'])
    expect(args.filter((arg) => arg === 'mousemove')).toHaveLength(9)
  })
})

describe('X11 input', () => {
  it('runs xdotool once with the arguments', async () => {
    const { fake, desktop } = rig()
    await desktop.act(mouse('click'), geometry)
    expect(toolCalls(fake)).toEqual([['xdotool', 'mousemove', '1601', '901', 'click', '1']])
    expect(fake.calls.at(-1)?.options).toMatchObject({ env })
  })

  it('refuses before running anything when the picture is missing', async () => {
    const { fake, desktop } = rig()
    await expect(desktop.act(mouse('click'), undefined)).rejects.toMatchObject({
      code: 'no_screen',
    })
    expect(fake.calls).toEqual([])
  })

  it('reports a locked session and a failing xdotool', async () => {
    const locked = rig()
    locked.fake.results.push(ok('c2'), ok('yes'))
    await expect(locked.desktop.act(mouse('click'), geometry)).rejects.toMatchObject({
      code: 'desktop_locked',
    })
    expect(toolCalls(locked.fake)).toEqual([])
    const failing = rig()
    failing.fake.results.push(...unlocked, { code: 1, stdout: '', stderr: 'x' })
    await expect(failing.desktop.act(mouse('click'), geometry)).rejects.toMatchObject({
      code: 'failed',
    })
  })
})
