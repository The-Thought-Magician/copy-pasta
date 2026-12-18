import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeRun, type RunCall } from '../test/fakes.ts'
import { fakeJpeg } from '../test/jpeg.ts'
import { scratchDir } from '../test/scratch.ts'
import type { Action, Geometry } from './desktop.ts'
import {
  BOUNDS_SCRIPT,
  createMacDesktop,
  INPUT_SCRIPT,
  KEYS_SCRIPT,
  macCall,
  TEXT_SCRIPT,
} from './macdesktop.ts'
import type { Run, RunResult } from './run.ts'

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' })
const geometry: Geometry = {
  width: 1600,
  height: 900,
  left: 0,
  top: 0,
  desktopWidth: 1600,
  desktopHeight: 900,
}
const PIXELS = '/tmp/x\n  pixelWidth: 3024\n  pixelHeight: 1964\n'

// Plays screencapture and sips by writing the files they would write.
async function rig(sizes: number[] = [5000]) {
  const tmp = await scratchDir()
  const fake = new FakeRun()
  const files: string[][] = []
  const run: Run = async (file, args, options) => {
    if (file === 'screencapture') {
      files.push(await readdir(tmp))
      await writeFile(String(args.at(-1)), fakeJpeg(3024, 1964, 1000))
      return fake.run(file, args, options)
    }
    if (file === 'sips' && args.includes('--out')) {
      const size = sizes.shift() ?? 5000
      await writeFile(String(args.at(-1)), fakeJpeg(1600, 1039, size))
    }
    return fake.run(file, args, options)
  }
  return { tmp, fake, files, desktop: createMacDesktop({ run, tmp }) }
}

describe('macOS capture', () => {
  it('takes the picture to a temporary file, scales it, and removes the file', async () => {
    const { tmp, fake, files, desktop } = await rig()
    fake.results.push(ok('0 0 1512 982\n'), ok(), ok(PIXELS), ok())
    const shot = await desktop.capture()
    expect(shot).toMatchObject({
      width: 1600,
      height: 1039,
      left: 0,
      top: 0,
      desktopWidth: 1512,
      desktopHeight: 982,
    })
    expect(shot.jpeg).toHaveLength(5000)
    const [bounds, capture, info, resize] = fake.calls as [RunCall, RunCall, RunCall, RunCall]
    expect(bounds.file).toBe('osascript')
    expect(bounds.args).toEqual(['-l', 'JavaScript', '-e', BOUNDS_SCRIPT])
    const dir =
      capture.args
        .at(-1)
        ?.toString()
        .replace(/\/screen\.jpg$/, '') ?? ''
    expect(dir.startsWith(join(tmp, 'cp-'))).toBe(true)
    expect(capture).toMatchObject({ file: 'screencapture' })
    expect(capture.args).toEqual(['-x', '-m', '-t', 'jpg', join(dir, 'screen.jpg')])
    expect(info.args).toEqual(['-g', 'pixelWidth', '-g', 'pixelHeight', join(dir, 'screen.jpg')])
    expect(resize.file).toBe('sips')
    expect(resize.args).toEqual([
      '-s',
      'format',
      'jpeg',
      '-s',
      'formatOptions',
      '70',
      '--resampleHeightWidth',
      '1039',
      '1600',
      join(dir, 'screen.jpg'),
      '--out',
      join(dir, 'small.jpg'),
    ])
    expect(files).toHaveLength(1)
    expect(await readdir(tmp)).toEqual([])
  })

  it('lowers the quality until the picture fits', async () => {
    const { fake, desktop } = await rig([700_001, 700_001, 3000])
    fake.results.push(ok('0 0 1512 982'), ok(), ok(PIXELS))
    expect((await desktop.capture()).jpeg).toHaveLength(3000)
    const qualities = fake.calls
      .filter((call) => call.args.includes('formatOptions'))
      .map((call) => call.args[5])
    expect(qualities).toEqual(['70', '55', '40'])
  })

  it('keeps a small screen at its size', async () => {
    const { fake, desktop } = await rig()
    fake.results.push(ok('-1440 25 1440 900'), ok(), ok('  pixelWidth: 1440\n  pixelHeight: 900\n'))
    expect(await desktop.capture()).toMatchObject({
      width: 1440,
      height: 900,
      left: -1440,
      top: 25,
    })
    expect(fake.calls[3]?.args.slice(6, 9)).toEqual(['--resampleHeightWidth', '900', '1440'])
  })

  it('reports a locked screen before taking a picture', async () => {
    const { tmp, fake, desktop } = await rig()
    fake.results.push(ok('locked\n'))
    await expect(desktop.capture()).rejects.toMatchObject({ code: 'desktop_locked' })
    expect(fake.calls).toHaveLength(1)
    expect(await readdir(tmp)).toEqual([])
  })

  it.each([
    ['osascript fails', [{ code: 1, stdout: '0 0 1 1', stderr: '' }]],
    ['odd bounds', [ok('0 0 big small')]],
    ['screencapture fails', [ok('0 0 1512 982'), { code: 1, stdout: '', stderr: 'denied' }]],
    ['sips cannot read the size', [ok('0 0 1512 982'), ok(), ok('nothing')]],
    ['sips fails on the size', [ok('0 0 1512 982'), ok(), { code: 1, stdout: PIXELS, stderr: '' }]],
    [
      'sips fails to scale',
      [ok('0 0 1512 982'), ok(), ok(PIXELS), { code: 1, stdout: '', stderr: '' }],
    ],
  ])('fails when %s, and still removes the file', async (_name, results) => {
    const { tmp, fake, desktop } = await rig()
    fake.results.push(...results)
    await expect(desktop.capture()).rejects.toMatchObject({ code: 'failed' })
    expect(await readdir(tmp)).toEqual([])
  })

  it('fails when the picture is too large at every quality', async () => {
    const { fake, desktop } = await rig([700_001, 700_001, 700_001])
    fake.results.push(ok('0 0 1512 982'), ok(), ok(PIXELS))
    await expect(desktop.capture()).rejects.toMatchObject({ code: 'failed' })
  })
})

const mouse = (action: 'click' | 'right' | 'double' | 'move'): Action => ({
  t: 'input.mouse',
  re: 'r',
  action,
  x: 800,
  y: 450,
})
const nums = (...values: number[]) => values.map((value) => `_${value}`)

describe('macCall', () => {
  it.each([
    ['move', mouse('move'), [0, 800, 450]],
    ['click', mouse('click'), [0, 800, 450, 8, 1, 0, 1, 800, 450, 2, 800, 450]],
    ['right click', mouse('right'), [0, 800, 450, 8, 1, 0, 3, 800, 450, 4, 800, 450]],
    [
      'double click',
      mouse('double'),
      [0, 800, 450, 8, 1, 0, 1, 800, 450, 2, 800, 450, 8, 2, 0, 1, 800, 450, 2, 800, 450],
    ],
    ['scroll up', { t: 'input.scroll', re: 'r', x: 800, y: 450, steps: 2 }, [0, 800, 450, 6, 6, 0]],
    [
      'scroll down',
      { t: 'input.scroll', re: 'r', x: 800, y: 450, steps: -1 },
      [0, 800, 450, 6, -3, 0],
    ],
  ] as [string, Action, number[]][])(
    '%s plays numbers with the fixed script',
    (_name, action, ops) => {
      expect(macCall(action, geometry)).toEqual({ script: INPUT_SCRIPT, args: nums(...ops) })
    },
  )

  it('plays a drag as a press, dragged moves and a release', () => {
    const call = macCall({ t: 'input.drag', re: 'r', x: 0, y: 0, toX: 1599, toY: 899 }, geometry)
    expect(call.script).toBe(INPUT_SCRIPT)
    expect(call.args.slice(0, 12)).toEqual(nums(0, 0, 0, 8, 1, 0, 1, 0, 0, 7, 60, 0))
    expect(call.args.slice(-3)).toEqual(nums(2, 1599, 899))
    expect(call.args.filter((arg) => arg === '_5')).toHaveLength(8)
    expect(call.args).toHaveLength(12 + 8 * 6 + 3)
  })

  it('passes text as the only argument, whatever it holds', () => {
    const text = '-e "quoted" $(rm -rf ~) \'x\' \\ \n\t{}'
    expect(macCall({ t: 'input.text', re: 'r', text }, geometry)).toEqual({
      script: TEXT_SCRIPT,
      args: [`_${text}`],
    })
  })

  it.each([
    ['letter', 'c', ['ctrl', 'shift'], [8, 'control', 'shift']],
    ['digit', '5', [], [23]],
    ['named key', 'pagedown', ['alt'], [121, 'option']],
    ['command key', 'e', ['win'], [14, 'command']],
    ['function key', 'f10', [], [109]],
    ['super key alone', 'win', [], [55]],
  ] as [string, string, ('ctrl' | 'alt' | 'shift' | 'win')[], (string | number)[]][])(
    'maps a %s to a key code and modifier names',
    (_name, key, mods, expected) => {
      expect(macCall({ t: 'input.keys', re: 'r', key, mods }, geometry)).toEqual({
        script: KEYS_SCRIPT,
        args: expected.map((value) => `_${value}`),
      })
    },
  )

  it('needs a picture to aim at', () => {
    expect(() => macCall(mouse('click'), undefined)).toThrow(
      expect.objectContaining({ code: 'no_screen' }),
    )
  })
})

describe('macOS input', () => {
  it('runs osascript with the script and the arguments after it', async () => {
    const { fake, desktop } = await rig()
    fake.results.push(ok('ok\n'))
    await desktop.act({ t: 'input.text', re: 'r', text: '-x' }, geometry)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]).toMatchObject({
      file: 'osascript',
      args: ['-l', 'JavaScript', '-e', TEXT_SCRIPT, '_-x'],
    })
  })

  it('reports a locked screen and failures', async () => {
    const { fake, desktop } = await rig()
    fake.results.push(ok('locked\n'), { code: 1, stdout: 'ok', stderr: '' }, ok('what\n'))
    const act = () => desktop.act(mouse('click'), geometry)
    await expect(act()).rejects.toMatchObject({ code: 'desktop_locked' })
    await expect(act()).rejects.toMatchObject({ code: 'failed' })
    await expect(act()).rejects.toMatchObject({ code: 'failed' })
  })
})

describe('macOS scripts', () => {
  it('are fixed text that read their values from arguments only', () => {
    for (const script of [INPUT_SCRIPT, TEXT_SCRIPT, KEYS_SCRIPT, BOUNDS_SCRIPT]) {
      expect(script).toContain('CGSSessionScreenIsLocked')
      expect(script).not.toContain('${')
    }
  })
})
