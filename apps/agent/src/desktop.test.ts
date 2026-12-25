import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { POWERSHELL } from './clipboard.ts'
import {
  type Action,
  type Area,
  type Click,
  checkShot,
  createWindowsDesktop,
  DesktopError,
  framed,
  type Geometry,
  inputScript,
  parseCapture,
  plan,
  planClick,
} from './desktop.ts'
import { ADD_NATIVE, NATIVE_SOURCE } from './native.ts'
import type { Run } from './run.ts'
import { WORKER_SOURCE } from './worker-source.ts'

const geometry: Geometry = {
  width: 1600,
  height: 900,
  left: -1920,
  top: 0,
  desktopWidth: 3840,
  desktopHeight: 1080,
}
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const good = (jpeg = JPEG) =>
  `ok\r\n-1920 0 3840 1080 1600 900\r\n${jpeg.length}\r\n${jpeg.toString('base64')}\r\n`

const mouse = (action: 'click' | 'right' | 'double' | 'move', x: number, y: number): Action => ({
  t: 'input.mouse',
  re: 'r',
  action,
  x,
  y,
})

describe('the Windows calls', () => {
  it('fit a single-quoted, single-line PowerShell string', () => {
    expect(NATIVE_SOURCE).not.toContain("'")
    expect(NATIVE_SOURCE).not.toContain('\n')
    expect(NATIVE_SOURCE).not.toContain('//')
    expect(ADD_NATIVE).toBe(`Add-Type -TypeDefinition '${NATIVE_SOURCE}'`)
  })

  it('use SendInput with the size of the real struct, and never SendKeys', () => {
    expect(NATIVE_SOURCE).toContain('SendInput(')
    expect(NATIVE_SOURCE).toContain('Marshal.SizeOf(typeof(INPUT))')
    expect(NATIVE_SOURCE).toContain('[FieldOffset(0)] public MOUSEINPUT mi')
    expect(NATIVE_SOURCE).not.toMatch(/SendKeys/i)
  })

  it.each([
    ['the PowerShell fallback', NATIVE_SOURCE],
    ['the worker', WORKER_SOURCE],
  ])('press real keys in a Linux window, in %s', (_name, source) => {
    expect(source).toContain('"msrdc"')
    expect(source).toContain('if (linux < 0) linux = LinuxWindow(out layout) ? 1 : 0;')
    expect(source).toContain('VkKeyScanExW')
    expect(source).toContain('MapVirtualKeyExW')
    expect(source).toContain('if (mods > 1 || vk == 0xFF) return 0;')
    expect(source).toMatch(/finally\s*\{\s*if \(shift && !Send/)
    expect(source).toContain('Key(0, (ushort)a, 4), Key(0, (ushort)a, 6)')
  })
})

describe('screen script', () => {
  async function script() {
    const fake = new FakeRun()
    fake.results.push({ code: 0, stdout: good(), stderr: '' })
    await createWindowsDesktop(fake.run).capture()
    return fake.calls[0]
  }

  it('runs through PowerShell on stdin with a time limit', async () => {
    const call = await script()
    expect(call?.file).toBe(POWERSHELL)
    expect(call?.args).toEqual(['-NoProfile', '-NonInteractive', '-Command', '-'])
    expect(call?.options.cwd).toBe('/mnt/c')
    expect(call?.options.timeoutMs).toBe(30_000)
  })

  it('is one guarded line that checks the desktop first and writes no file', async () => {
    const input = (await script())?.options.input ?? ''
    expect(input).toMatch(/^try \{ [^\n]* \} catch \{ exit 1 \}; exit 0\n$/)
    expect(input).toContain('[CpWin]::Aware()')
    expect(input.indexOf('[CpWin]::Desktop()')).toBeLessThan(input.indexOf('CopyFromScreen'))
    expect(input).toContain('CopyFromScreen')
    expect(input).not.toMatch(
      /Out-File|Set-Content|\.Save\(\$[a-z]*Path|GetTempFileName|\[IO\.File\]|\[System\.IO\.File\]/,
    )
  })

  it('scales to 1600 pixels and steps the JPEG quality down until it fits', async () => {
    const input = (await script())?.options.input ?? ''
    expect(input).toContain('[math]::Min(1600, $w)')
    expect(input).toContain('foreach ($q in 70, 55, 40)')
    expect(input).toContain('if ($bytes.Length -le 700000) { break }')
    expect(input).toContain("$_.MimeType -eq 'image/jpeg'")
  })

  it('gives back the picture and where the desktop sits', async () => {
    const fake = new FakeRun()
    fake.results.push({ code: 0, stdout: good(), stderr: '' })
    expect(await createWindowsDesktop(fake.run).capture()).toEqual({ jpeg: JPEG, ...geometry })
  })

  it('says so in plain words when the desktop is locked or missing', async () => {
    for (const [state, code] of [
      ['locked', 'desktop_locked'],
      ['nodesktop', 'no_desktop'],
    ] as const) {
      const fake = new FakeRun()
      fake.results.push({ code: 0, stdout: `${state}\n`, stderr: '' })
      await expect(createWindowsDesktop(fake.run).capture()).rejects.toMatchObject({ code })
    }
  })

  it('fails when PowerShell fails, or the program cannot start', async () => {
    const fake = new FakeRun()
    fake.results.push({ code: 1, stdout: '', stderr: 'x' }, new Error('process timed out'))
    const desktop = createWindowsDesktop(fake.run)
    await expect(desktop.capture()).rejects.toMatchObject({ code: 'failed' })
    await expect(desktop.capture()).rejects.toThrow('process timed out')
  })
})

describe('parseCapture', () => {
  const sizes = '-1920 0 3840 1080 1600 900'
  const body = JPEG.toString('base64')

  it.each([
    ['empty output', ''],
    ['no state line', `${sizes}\n${JPEG.length}\n${body}`],
    ['sizes missing', `ok\n${JPEG.length}\n${body}`],
    ['sizes with letters', `ok\n1 2 x 4 5 6\n${JPEG.length}\n${body}`],
    ['a width over 1600', `ok\n0 0 3840 1080 1601 900\n${JPEG.length}\n${body}`],
    ['a zero size', `ok\n0 0 0 1080 1600 900\n${JPEG.length}\n${body}`],
    ['a zero desktop height', `ok\n0 0 3840 0 1600 900\n${JPEG.length}\n${body}`],
    ['a zero picture height', `ok\n0 0 3840 1080 1600 0\n${JPEG.length}\n${body}`],
    ['a length that does not match', `ok\n${sizes}\n${JPEG.length + 1}\n${body}`],
    ['text that is not base64', `ok\n${sizes}\n${JPEG.length}\n***`],
    ['no JPEG signature', `ok\n${sizes}\n3\n${Buffer.from([1, 2, 3]).toString('base64')}`],
    [
      'a signature that stops early',
      `ok\n${sizes}\n2\n${Buffer.from([0xff, 0xd8]).toString('base64')}`,
    ],
    ['more lines than expected', `ok\n${sizes}\n${JPEG.length}\n${body}\nextra`],
    [
      'a picture over the limit',
      `ok\n${sizes}\n700001\n${Buffer.alloc(700001, 1).toString('base64')}`,
    ],
  ])('rejects %s', (_name, stdout) => {
    expect(() => parseCapture(stdout)).toThrow(DesktopError)
  })

  it('accepts a picture of exactly the limit', () => {
    const big = Buffer.alloc(700_000, 1)
    big.set([0xff, 0xd8, 0xff])
    expect(parseCapture(good(big)).jpeg.length).toBe(700_000)
  })
})

describe('plan', () => {
  // 1600 by 900 picture: 65536 / 1600 = 40.96 per pixel across, 65536 / 900 = 72.82 down.
  it('moves to the middle of the pixel, as a share of the whole virtual desktop', () => {
    expect(plan(mouse('move', 0, 0), geometry)).toEqual([0, 20, 36])
    expect(plan(mouse('move', 799, 449), geometry)).toEqual([0, 32748, 32732])
    expect(plan(mouse('move', 1599, 899), geometry)).toEqual([0, 65516, 65500])
  })

  it('clicks left, right and double', () => {
    expect(plan(mouse('click', 0, 0), geometry)).toEqual([0, 20, 36, 1, 2, 0, 1, 4, 0])
    expect(plan(mouse('right', 0, 0), geometry)).toEqual([0, 20, 36, 1, 8, 0, 1, 16, 0])
    expect(plan(mouse('double', 0, 0), geometry)).toEqual([
      0, 20, 36, 1, 2, 0, 1, 4, 0, 1, 2, 0, 1, 4, 0,
    ])
  })

  it('presses at the start, moves in steps, and lets go at the end', () => {
    const ops = plan({ t: 'input.drag', re: 'r', x: 0, y: 0, toX: 1599, toY: 899 }, geometry)
    expect(ops.slice(0, 9)).toEqual([0, 20, 36, 1, 2, 0, 5, 60, 0])
    expect(ops.slice(-9)).toEqual([0, 65516, 65500, 5, 15, 0, 1, 4, 0])
    expect(ops.filter((_, index) => index % 3 === 0 && ops[index] === 0)).toHaveLength(9)
  })

  it('turns scroll steps into wheel notches, up positive', () => {
    expect(plan({ t: 'input.scroll', re: 'r', x: 0, y: 0, steps: 3 }, geometry)).toEqual([
      0, 20, 36, 2, 360, 0,
    ])
    expect(plan({ t: 'input.scroll', re: 'r', x: 0, y: 0, steps: -2 }, geometry)).toEqual([
      0, 20, 36, 2, -240, 0,
    ])
  })

  it.each([
    [mouse('click', 1600, 0)],
    [mouse('click', 0, 900)],
    [{ t: 'input.drag', re: 'r', x: 0, y: 0, toX: 1600, toY: 0 } as Action],
    [{ t: 'input.scroll', re: 'r', x: 0, y: 900, steps: 1 } as Action],
  ])('refuses a point outside the picture', (action) => {
    expect(() => plan(action, geometry)).toThrow(expect.objectContaining({ code: 'out_of_range' }))
  })

  it.each([
    [mouse('click', 0, 0)],
    [{ t: 'input.drag', re: 'r', x: 0, y: 0, toX: 1, toY: 1 } as Action],
    [{ t: 'input.scroll', re: 'r', x: 0, y: 0, steps: 1 } as Action],
  ])('needs a picture for a pointer action', (action) => {
    expect(() => plan(action, undefined)).toThrow(expect.objectContaining({ code: 'no_screen' }))
  })

  it('types UTF-16 units, Enter for a newline, Tab for a tab, and nothing for a carriage return', () => {
    const text = (value: string) => plan({ t: 'input.text', re: 'r', text: value }, undefined)
    expect(text('a+^%~{}')).toEqual([...'a+^%~{}'].flatMap((char) => [4, char.charCodeAt(0), 0]))
    expect(text('é')).toEqual([4, 0xe9, 0])
    expect(text('🎉')).toEqual([4, 0xd83c, 0, 4, 0xdf89, 0])
    expect(text('a\r\nb\tc')).toEqual([
      4, 97, 0, 3, 13, 0, 3, 13, 2, 4, 98, 0, 3, 9, 0, 3, 9, 2, 4, 99, 0,
    ])
  })

  const keys = (key: string, mods: string[] = []) =>
    plan({ t: 'input.keys', re: 'r', key, mods } as Action, undefined)

  it('presses a single key down and up', () => {
    expect(keys('enter')).toEqual([3, 0x0d, 0, 3, 0x0d, 2])
    expect(keys('esc')).toEqual([3, 0x1b, 0, 3, 0x1b, 2])
    expect(keys('f1')).toEqual([3, 0x70, 0, 3, 0x70, 2])
    expect(keys('f12')).toEqual([3, 0x7b, 0, 3, 0x7b, 2])
    expect(keys('a')).toEqual([3, 0x41, 0, 3, 0x41, 2])
    expect(keys('z')).toEqual([3, 0x5a, 0, 3, 0x5a, 2])
    expect(keys('0')).toEqual([3, 0x30, 0, 3, 0x30, 2])
    expect(keys('9')).toEqual([3, 0x39, 0, 3, 0x39, 2])
  })

  it('sends the extended-key flag for arrows, navigation keys and Windows', () => {
    for (const [key, code] of [
      ['up', 0x26],
      ['down', 0x28],
      ['left', 0x25],
      ['right', 0x27],
      ['home', 0x24],
      ['end', 0x23],
      ['pageup', 0x21],
      ['pagedown', 0x22],
      ['delete', 0x2e],
      ['win', 0x5b],
    ] as const) {
      expect(keys(key)).toEqual([3, code, 1, 3, code, 3])
    }
    expect(keys('backspace')).toEqual([3, 8, 0, 3, 8, 2])
    expect(keys('tab')).toEqual([3, 9, 0, 3, 9, 2])
    expect(keys('space')).toEqual([3, 0x20, 0, 3, 0x20, 2])
  })

  it('holds the modifiers around the key and lets them go in reverse', () => {
    expect(keys('c', ['ctrl'])).toEqual([3, 0xa2, 0, 3, 0x43, 0, 3, 0x43, 2, 3, 0xa2, 2])
    expect(keys('esc', ['ctrl', 'shift'])).toEqual([
      3, 0xa2, 0, 3, 0xa0, 0, 3, 0x1b, 0, 3, 0x1b, 2, 3, 0xa0, 2, 3, 0xa2, 2,
    ])
    expect(keys('tab', ['alt'])).toEqual([3, 0xa4, 0, 3, 9, 0, 3, 9, 2, 3, 0xa4, 2])
    expect(keys('e', ['win'])).toEqual([3, 0x5b, 1, 3, 0x45, 0, 3, 0x45, 2, 3, 0x5b, 3])
  })
})

describe('input script', () => {
  it('holds only numbers from the request, so no text can become a command', () => {
    const evil = '\'; Remove-Item -Recurse C:\\ #" $(calc) `n'
    const ops = plan({ t: 'input.text', re: 'r', text: evil }, undefined)
    const script = inputScript(ops)
    expect(script).toContain(`[CpWin]::Play([int[]]@(${ops.join(',')}))`)
    expect(script).toMatch(/\[CpWin\]::Play\(\[int\[\]\]@\([0-9,]+\)\)/)
    expect(script).not.toContain('Remove-Item')
    expect(script).not.toContain('calc')
  })

  it('checks the desktop before it plays anything, in one guarded line', () => {
    const script = inputScript([3, 13, 0])
    expect(script).toMatch(/^try \{ [^\n]* \} catch \{ exit 1 \}; exit 0\n$/)
    expect(script.indexOf('[CpWin]::Desktop()')).toBeLessThan(script.indexOf('[CpWin]::Play('))
    expect(script).not.toContain('CopyFromScreen')
  })
})

describe('input', () => {
  async function act(stdout: string, code = 0, action: Action = mouse('click', 1, 1)) {
    const fake = new FakeRun()
    fake.results.push({ code, stdout, stderr: '' })
    const done = createWindowsDesktop(fake.run).act(action, geometry)
    return { fake, done }
  }

  it('holds the keys around a click, and lets them go in the opposite order', async () => {
    const fake = new FakeRun()
    fake.results.push({ code: 0, stdout: 'ok', stderr: '' })
    const click: Click = {
      t: 'input.click',
      re: 'c',
      action: 'right',
      x: 0,
      y: 0,
      mods: ['shift', 'win'],
    }
    await createWindowsDesktop(fake.run).click(click, geometry)
    expect(fake.calls[0]?.options.input).toContain('[CpWin]::Play([int[]]@(3,160,0,3,91,1,0,')
    expect(planClick(click, geometry).slice(-6)).toEqual([3, 0x5b, 3, 3, 0xa0, 2])
  })

  it('double clicks with two presses, and refuses a point outside the picture', () => {
    const double: Click = { t: 'input.click', re: 'c', action: 'double', x: 0, y: 0, mods: [] }
    expect(
      planClick(double, geometry).filter((n, i, all) => n === 1 && all[i + 1] === 2),
    ).toHaveLength(2)
    expect(() => planClick({ ...double, x: 5000 }, geometry)).toThrow(
      expect.objectContaining({ code: 'out_of_range' }),
    )
  })

  it('runs one script with a time limit and succeeds on ok', async () => {
    const { fake, done } = await act('ok\r\n')
    await expect(done).resolves.toBeUndefined()
    expect(fake.calls[0]?.file).toBe(POWERSHELL)
    expect(fake.calls[0]?.options.timeoutMs).toBe(30_000)
    expect(fake.calls[0]?.options.input).toContain('[CpWin]::Play(')
  })

  it.each([
    ['locked', 0, 'desktop_locked'],
    ['nodesktop', 0, 'no_desktop'],
    ['blocked', 0, 'input_blocked'],
    ['bad', 0, 'failed'],
    ['', 0, 'failed'],
    ['ok', 1, 'failed'],
  ])('says %s (exit %i) as %s', async (stdout, code, expected) => {
    const { done } = await act(stdout, code)
    await expect(done).rejects.toMatchObject({ code: expected })
  })

  it('runs nothing for a point outside the picture', async () => {
    const fake = new FakeRun()
    expect(() => createWindowsDesktop(fake.run).act(mouse('click', 5000, 1), geometry)).toThrow(
      DesktopError,
    )
    expect(fake.calls).toEqual([])
  })

  it('runs scripts one at a time, and keeps going after a failure', async () => {
    const order: string[] = []
    let releaseFirst: () => void = () => undefined
    const run: Run = async (_file, _args, options) => {
      const mark = options?.input?.includes('CopyFromScreen') ? 'capture' : 'input'
      order.push(`start ${mark}`)
      if (order.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
        order.push(`end ${mark}`)
        throw new Error('boom')
      }
      order.push(`end ${mark}`)
      return { code: 0, stdout: mark === 'capture' ? good() : 'ok\n', stderr: '' }
    }
    const desktop = createWindowsDesktop(run)
    const first = desktop.capture().catch(() => 'failed first')
    const second = desktop.act(mouse('click', 1, 1), geometry)
    await Promise.resolve()
    expect(order).toEqual(['start capture'])
    releaseFirst()
    expect(await first).toBe('failed first')
    await second
    expect(order).toEqual(['start capture', 'end capture', 'start input', 'end input'])
  })
})

describe('pointing in a picture of one monitor', () => {
  // Two monitors side by side: the left one 1920 by 1080, the main one 2560 by 1440 to its right.
  // The virtual desktop is 4480 by 1440, starting at -1920.
  const desktop = { left: -1920, top: 0, desktopWidth: 4480, desktopHeight: 1440 }
  const main: Geometry = {
    ...desktop,
    width: 1280,
    height: 720,
    area: { left: 0, top: 0, width: 2560, height: 1440 },
  }
  const side: Geometry = {
    ...desktop,
    width: 1600,
    height: 900,
    area: { left: -1920, top: 0, width: 1920, height: 1080 },
  }
  // The value that SendInput wants for a pixel of the desktop, with half a pixel to land in the middle.
  const abs = (pixel: number, size: number) => Math.round((pixel * 65536) / size)

  it('lands on the monitor, scaled from the picture to its pixels', () => {
    // Picture pixel (0, 0) of the main monitor is its pixel (1, 1) at the middle of the first two pixels.
    expect(plan(mouse('move', 0, 0), main)).toEqual([0, abs(1920 + 1, 4480), abs(1, 1440)])
    // The last picture pixel of the main monitor is near its bottom right corner.
    expect(plan(mouse('move', 1279, 719), main)).toEqual([
      0,
      abs(1920 + 2559, 4480),
      abs(1439, 1440),
    ])
  })

  it('lands on a monitor to the left of the main one, where the desktop starts at a negative number', () => {
    expect(plan(mouse('move', 0, 0), side)).toEqual([0, abs(0.6, 4480), abs(0.6, 1440)])
    expect(plan(mouse('move', 800, 450), side)).toEqual([
      0,
      abs(960 + 0.6, 4480),
      abs(540 + 0.6, 1440),
    ])
  })

  it('keeps the click, the drag and the scroll on the monitor', () => {
    expect(plan(mouse('click', 0, 0), side).slice(0, 3)).toEqual([
      0,
      abs(0.6, 4480),
      abs(0.6, 1440),
    ])
    const ops = plan({ t: 'input.drag', re: 'r', x: 0, y: 0, toX: 1599, toY: 899 }, side)
    expect(ops.slice(0, 3)).toEqual([0, abs(0.6, 4480), abs(0.6, 1440)])
    expect(ops.slice(-9, -6)).toEqual([0, abs(1920 - 0.6, 4480), abs(1080 - 0.6, 1440)])
    expect(plan({ t: 'input.scroll', re: 'r', x: 800, y: 450, steps: 2 }, side).slice(-3)).toEqual([
      2, 240, 0,
    ])
  })

  it('still refuses a point outside the picture of the monitor', () => {
    expect(() => plan(mouse('click', 1280, 0), main)).toThrow(
      expect.objectContaining({ code: 'out_of_range' }),
    )
  })

  it('does not change the numbers for a picture of the whole desktop', () => {
    expect(plan(mouse('move', 799, 449), geometry)).toEqual([0, 32748, 32732])
  })

  it('accepts a picture of an area inside the desktop and refuses one outside', () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 1])
    expect(checkShot(main, jpeg).area).toEqual(main.area)
    const bad = (area: Area) => () => checkShot({ ...main, area }, jpeg)
    expect(bad({ left: -1921, top: 0, width: 100, height: 100 })).toThrow()
    expect(bad({ left: 0, top: -1, width: 100, height: 100 })).toThrow()
    expect(bad({ left: 2000, top: 0, width: 2561, height: 100 })).toThrow()
    expect(bad({ left: 0, top: 0, width: 100, height: 1441 })).toThrow()
    expect(bad({ left: 0, top: 0, width: 0, height: 100 })).toThrow()
    expect(bad({ left: 0, top: 0, width: 100, height: 0 })).toThrow()
  })
})

describe('framed', () => {
  const shot = { jpeg: JPEG, ...geometry }

  it('says nothing changed when the bytes hash to the last hash', () => {
    const first = framed(shot, undefined)
    expect(first).toMatchObject({ jpeg: JPEG, width: 1600 })
    const hash = 'hash' in first ? first.hash : ''
    expect(hash).toMatch(/^[0-9a-f]{16}$/)
    expect(framed(shot, hash)).toEqual({ same: true, hash })
    expect(framed({ ...shot, jpeg: Buffer.from([0xff, 0xd8, 0xff, 9]) }, hash)).toHaveProperty(
      'jpeg',
    )
  })
})
