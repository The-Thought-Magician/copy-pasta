import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import {
  type Action,
  type Click,
  DesktopError,
  type Geometry,
  plan,
  planClick,
  type WindowsDesktop,
} from './desktop.ts'
import { createHelper, createHelperDesktop, createHelperState, HELPER_EXE } from './helper.ts'

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const picture = {
  ok: true,
  desktop: 'Winlogon',
  left: 0,
  top: 0,
  desktopWidth: 1920,
  desktopHeight: 1080,
  width: 1600,
  height: 900,
  jpeg: JPEG.toString('base64'),
}
const reply = (body: unknown) => ({ code: 0, stdout: `${JSON.stringify(body)}\n`, stderr: '' })
const geometry: Geometry = {
  width: 1600,
  height: 900,
  left: 0,
  top: 0,
  desktopWidth: 1920,
  desktopHeight: 1080,
}
const click: Action = { t: 'input.mouse', re: 'r', action: 'click', x: 10, y: 20 }

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise
  } catch (error) {
    return error instanceof DesktopError ? error.code : 'other'
  }
  return undefined
}

describe('the helper client', () => {
  it('runs its exe from WSL in client mode with the request as JSON on stdin', async () => {
    const fake = new FakeRun()
    fake.results.push(reply({ ok: true }))
    await createHelper(fake.run).input([0, 1, 2])
    const [call] = fake.calls
    expect(call?.file).toBe(HELPER_EXE)
    expect(HELPER_EXE).toBe('/mnt/c/Program Files/copy-pasta/copypasta-helper.exe')
    expect(call?.args).toEqual(['client'])
    expect(JSON.parse(call?.options.input ?? '')).toEqual({ op: 'input', ops: [0, 1, 2] })
    expect(call?.options.cwd).toBe('/mnt/c')
  })

  it.each([
    ['the exe is missing', new Error('spawn ENOENT')],
    ['the exe fails', { code: 1, stdout: '', stderr: '' }],
    ['the service is not running', reply({ ok: false, code: 'unavailable' })],
    ['nobody is at the console', reply({ ok: false, code: 'no_session' })],
  ])('treats a helper as absent when %s', async (_name, result) => {
    for (const ask of [
      (helper: ReturnType<typeof createHelper>) => helper.status(),
      (helper: ReturnType<typeof createHelper>) => helper.capture(),
      (helper: ReturnType<typeof createHelper>) => helper.unlock(),
    ]) {
      const fake = new FakeRun()
      fake.results.push(result)
      expect(await ask(createHelper(fake.run))).toBeUndefined()
    }
    const fake = new FakeRun()
    fake.results.push(result)
    expect(await createHelper(fake.run).input([0, 1, 2])).toBe(false)
  })

  it('reads the status', async () => {
    const fake = new FakeRun()
    fake.results.push(reply({ ok: true, pin: true }), reply({ ok: true, pin: false }))
    const helper = createHelper(fake.run)
    expect(await helper.status()).toEqual({ pin: true })
    expect(await helper.status()).toEqual({ pin: false })
  })

  it('reads the lock when the helper reports it, and takes an older helper without it', async () => {
    const fake = new FakeRun()
    fake.results.push(
      reply({ ok: true, pin: true, locked: true }),
      reply({ ok: true, pin: true }),
      reply({ ok: true, pin: true, locked: 'yes' }),
    )
    const helper = createHelper(fake.run)
    expect(await helper.status()).toEqual({ pin: true, locked: true })
    expect(await helper.status()).toEqual({ pin: true })
    expect(await helper.status()).toBeUndefined()
  })

  it('treats an unreadable or refused status as no helper', async () => {
    const fake = new FakeRun()
    fake.results.push(
      { code: 0, stdout: 'nonsense', stderr: '' },
      reply({ ok: false, code: 'failed' }),
    )
    const helper = createHelper(fake.run)
    expect(await helper.status()).toBeUndefined()
    expect(await helper.status()).toBeUndefined()
  })

  it('returns a checked picture', async () => {
    const fake = new FakeRun()
    fake.results.push(reply(picture))
    expect(await createHelper(fake.run).capture()).toEqual({ jpeg: JPEG, ...geometry })
    expect(JSON.parse(fake.calls[0]?.options.input ?? '')).toEqual({ op: 'capture' })
  })

  it.each([
    ['text that is not JSON', { code: 0, stdout: 'oops', stderr: '' }],
    ['a reply of the wrong shape', reply({ ok: true })],
    ['a picture that is not a JPEG', reply({ ...picture, jpeg: 'AAAA' })],
    ['a picture with a bad size', reply({ ...picture, width: 0 })],
    ['a failure the agent does not know', reply({ ok: false, code: 'bad_request' })],
  ])('fails on %s', async (_name, result) => {
    const fake = new FakeRun()
    fake.results.push(result)
    expect(await codeOf(createHelper(fake.run).capture())).toBe('failed')
  })

  it('names the failures it knows in the agent words', async () => {
    const codes: [string, string][] = [
      ['no_desktop', 'no_desktop'],
      ['blocked', 'input_blocked'],
      ['uac_prompt', 'uac_prompt'],
      ['no_pin', 'no_pin'],
    ]
    for (const [code, expected] of codes) {
      const fake = new FakeRun()
      fake.results.push(reply({ ok: false, code }), reply({ ok: false, code }))
      const helper = createHelper(fake.run)
      expect(await codeOf(helper.capture())).toBe(expected)
      expect(await codeOf(helper.input([0, 1, 2]))).toBe(expected)
    }
  })

  it('reports whether the unlock worked', async () => {
    const fake = new FakeRun()
    fake.results.push(reply({ ok: true, unlocked: true }), reply({ ok: true, unlocked: false }))
    const helper = createHelper(fake.run)
    expect(await helper.unlock()).toBe(true)
    expect(await helper.unlock()).toBe(false)
    expect(JSON.parse(fake.calls[0]?.options.input ?? '')).toEqual({ op: 'unlock' })
    expect(fake.calls[0]?.options.timeoutMs).toBeLessThan(15_000)
    fake.results.push(reply({ ok: false, code: 'uac_prompt' }))
    expect(await codeOf(helper.unlock())).toBe('uac_prompt')
  })
})

describe('the desktop through the helper', () => {
  function setup() {
    const fake = new FakeRun()
    const used: string[] = []
    const fallback: WindowsDesktop = {
      capture: async () => {
        used.push('capture')
        return { jpeg: JPEG, ...geometry }
      },
      act: async () => {
        used.push('act')
      },
      click: async () => {
        used.push('click')
      },
    }
    return { fake, used, desktop: createHelperDesktop(createHelper(fake.run), fallback) }
  }

  it('takes the picture and sends the input through the helper when it answers', async () => {
    const { fake, used, desktop } = setup()
    fake.results.push(reply(picture), reply({ ok: true }))
    expect((await desktop.capture()).jpeg).toEqual(JPEG)
    await desktop.act(click, geometry)
    expect(used).toEqual([])
    expect(JSON.parse(fake.calls[1]?.options.input ?? '')).toEqual({
      op: 'input',
      ops: plan(click, geometry),
    })
  })

  it('clicks with a key held through the helper, or the plain desktop when it is not there', async () => {
    const held: Click = { t: 'input.click', re: 'c', action: 'click', x: 1, y: 1, mods: ['ctrl'] }
    const { fake, used, desktop } = setup()
    fake.results.push(reply({ ok: true }))
    await desktop.click(held, geometry)
    expect(JSON.parse(fake.calls[0]?.options.input ?? '')).toEqual({
      op: 'input',
      ops: planClick(held, geometry),
    })
    fake.results.push(new Error('spawn ENOENT'))
    await desktop.click(held, geometry)
    expect(used).toEqual(['click'])
  })

  it('falls back to the plain desktop when the helper is not there', async () => {
    const { fake, used, desktop } = setup()
    fake.results.push(new Error('spawn ENOENT'), new Error('spawn ENOENT'))
    await desktop.capture()
    await desktop.act(click, geometry)
    expect(used).toEqual(['capture', 'act'])
  })

  it('still refuses a point outside the picture before it asks the helper', async () => {
    const { fake, desktop } = setup()
    expect(await codeOf(desktop.act({ ...click, x: 5000 }, geometry))).toBe('out_of_range')
    expect(fake.calls).toEqual([])
  })
})

describe('typed text into a Linux window', () => {
  const text: Action = { t: 'input.text', re: 'r', text: 'ab' }
  function setup(front: 'yes' | 'no' | 'throws' | 'absent', plain: 'ok' | 'fails' = 'ok') {
    const fake = new FakeRun()
    const used: string[] = []
    const fallback: WindowsDesktop = {
      capture: async () => ({ jpeg: JPEG, ...geometry }),
      act: async (action) => {
        used.push(action.t)
        if (plain === 'fails') throw new DesktopError('input_blocked')
      },
      click: async () => undefined,
    }
    if (front !== 'absent') {
      fallback.front = async () => {
        used.push('front')
        if (front === 'throws') throw new DesktopError('failed')
        return front === 'yes'
      }
    }
    return { fake, used, desktop: createHelperDesktop(createHelper(fake.run), fallback) }
  }

  it('goes through the plain desktop, and the helper is not asked', async () => {
    const { fake, used, desktop } = setup('yes')
    await desktop.act(text, undefined)
    expect(used).toEqual(['front', 'input.text'])
    expect(fake.calls).toEqual([])
  })

  it('reports a failure of the plain desktop and never types through the helper as well', async () => {
    const { fake, used, desktop } = setup('yes', 'fails')
    expect(await codeOf(desktop.act(text, undefined))).toBe('input_blocked')
    expect(used).toEqual(['front', 'input.text'])
    expect(fake.calls).toEqual([])
  })

  it.each(['no', 'throws', 'absent'] as const)(
    'goes through the helper once when front is: %s',
    async (front) => {
      const { fake, used, desktop } = setup(front)
      fake.results.push(reply({ ok: true }))
      await desktop.act(text, undefined)
      expect(fake.calls).toHaveLength(1)
      expect(used).not.toContain('input.text')
    },
  )

  it('uses the plain desktop once when the window is not Linux and there is no helper', async () => {
    const { fake, used, desktop } = setup('no')
    fake.results.push(new Error('spawn ENOENT'))
    await desktop.act(text, undefined)
    expect(used).toEqual(['front', 'input.text'])
  })

  it('does not ask about the window for keys or the pointer', async () => {
    const { fake, used, desktop } = setup('yes')
    fake.results.push(reply({ ok: true }), reply({ ok: true }))
    await desktop.act({ t: 'input.keys', re: 'r', key: 'enter', mods: [] }, undefined)
    await desktop.act(click, geometry)
    expect(used).toEqual([])
    expect(fake.calls).toHaveLength(2)
  })
})

describe('the helper desktop with monitors and live frames', () => {
  const shot = { jpeg: JPEG, ...geometry }
  function setup(options: { plain?: 'locked' | 'ok' | 'other'; full?: boolean } = {}) {
    const fake = new FakeRun()
    const seen: unknown[] = []
    const fail = (code: ConstructorParameters<typeof DesktopError>[0]) =>
      Promise.reject(new DesktopError(code))
    const plain: WindowsDesktop = {
      capture: async (monitor) => {
        seen.push(['capture', monitor])
        if (options.plain === 'locked') return fail('desktop_locked')
        if (options.plain === 'other') return fail('failed')
        return shot
      },
      act: async () => undefined,
      click: async () => undefined,
      monitors: async () => [
        { id: 1, left: 0, top: 0, width: 1920, height: 1080, primary: true, dpi: 96 },
      ],
      watch: async (look) => {
        seen.push(['watch', look.monitor])
        if (options.plain === 'locked') return fail('no_desktop')
        if (options.plain === 'other') return fail('failed')
        return { same: true, hash: 'h' }
      },
    }
    const bare: WindowsDesktop = {
      capture: async () => shot,
      act: async () => undefined,
      click: async () => undefined,
    }
    return {
      fake,
      seen,
      desktop: createHelperDesktop(createHelper(fake.run), options.full === false ? bare : plain),
      bare,
    }
  }
  const look = { quality: 70, maxWidth: 1600 }

  it('takes one monitor from the plain desktop and asks the helper nothing', async () => {
    const { fake, seen, desktop } = setup()
    expect(await desktop.capture(2)).toEqual(shot)
    expect(seen).toEqual([['capture', 2]])
    expect(fake.calls).toEqual([])
  })

  it('shows the helper whole desktop when the plain desktop sees only a lock screen', async () => {
    const { fake, desktop } = setup({ plain: 'locked' })
    fake.results.push(reply(picture))
    expect((await desktop.capture(2)).jpeg).toEqual(JPEG)
  })

  it('keeps the error when the helper is not there either, or the error is another one', async () => {
    const locked = setup({ plain: 'locked' })
    locked.fake.results.push(new Error('spawn ENOENT'))
    expect(await codeOf(locked.desktop.capture(2))).toBe('desktop_locked')
    const other = setup({ plain: 'other' })
    expect(await codeOf(other.desktop.capture(2))).toBe('failed')
    expect(other.fake.calls).toEqual([])
  })

  it('lists the monitors and watches through the plain desktop', async () => {
    const { desktop, seen } = setup()
    expect(await desktop.monitors?.()).toHaveLength(1)
    expect(await desktop.watch?.({ ...look, monitor: 1 })).toEqual({ same: true, hash: 'h' })
    expect(seen).toEqual([['watch', 1]])
  })

  it('watches the helper picture, by its hash, when the plain desktop sees nothing', async () => {
    const { fake, desktop } = setup({ plain: 'locked' })
    fake.results.push(reply(picture), reply(picture))
    const first = await desktop.watch?.(look)
    expect(first).toMatchObject({ width: 1600 })
    const hash = (first as { hash: string }).hash
    expect(await desktop.watch?.({ ...look, since: hash })).toEqual({ same: true, hash })
  })

  it('keeps another error of the plain desktop, and one it cannot show with the helper', async () => {
    expect(await codeOf(setup({ plain: 'other' }).desktop.watch?.(look) as Promise<unknown>)).toBe(
      'failed',
    )
    const locked = setup({ plain: 'locked' })
    locked.fake.results.push(new Error('spawn ENOENT'))
    expect(await codeOf(locked.desktop.watch?.(look) as Promise<unknown>)).toBe('no_desktop')
  })

  it('has neither when the plain desktop has neither', () => {
    const { desktop } = setup({ full: false })
    expect(desktop.monitors).toBeUndefined()
    expect(desktop.watch).toBeUndefined()
  })
})

describe('the helper state', () => {
  it('lists unlock only when the helper answers and a PIN is stored', async () => {
    const fake = new FakeRun()
    const state = createHelperState(createHelper(fake.run))
    expect(state.features()).toEqual([])
    fake.results.push(reply({ ok: true, pin: true }))
    await state.refresh()
    expect(state.features()).toEqual(['unlock'])
    fake.results.push(reply({ ok: true, pin: false }))
    await state.refresh()
    expect(state.features()).toEqual([])
    fake.results.push(reply({ ok: true, pin: true }), new Error('gone'))
    await state.refresh()
    await state.refresh()
    expect(state.features()).toEqual([])
  })

  it('lists unlock.state only for a helper that reports the lock', async () => {
    const fake = new FakeRun()
    const state = createHelperState(createHelper(fake.run))
    fake.results.push(reply({ ok: true, pin: true, locked: false }))
    await state.refresh()
    expect(state.features()).toEqual(['unlock', 'unlock.state'])
    fake.results.push(reply({ ok: true, pin: true }))
    await state.refresh()
    expect(state.features()).toEqual(['unlock'])
  })

  it('looks at the lock at most once in two seconds, and shares a question in flight', async () => {
    const fake = new FakeRun()
    let at = 1000
    const state = createHelperState(createHelper(fake.run), () => at)
    fake.results.push(reply({ ok: true, pin: true, locked: true }))
    const both = await Promise.all([state.locked(), state.locked()])
    expect(both).toEqual([true, true])
    expect(fake.calls).toHaveLength(1)
    at += 1999
    expect(await state.locked()).toBe(true)
    expect(fake.calls).toHaveLength(1)
    at += 1
    fake.results.push(reply({ ok: true, pin: true, locked: false }))
    expect(await state.locked()).toBe(false)
    expect(fake.calls).toHaveLength(2)
  })

  it('uses what refresh saw, forgets it after an unlock, and does not keep a failed look', async () => {
    const fake = new FakeRun()
    let at = 0
    const state = createHelperState(createHelper(fake.run), () => at)
    fake.results.push(reply({ ok: true, pin: true, locked: true }))
    await state.refresh()
    expect(await state.locked()).toBe(true)
    expect(fake.calls).toHaveLength(1)
    fake.results.push(
      reply({ ok: true, unlocked: true }),
      reply({ ok: true, pin: true, locked: false }),
    )
    await state.unlock()
    expect(await state.locked()).toBe(false)
    at += 5000
    fake.results.push(new Error('gone'))
    expect(await state.locked()).toBeUndefined()
    fake.results.push(reply({ ok: true, pin: true, locked: true }))
    expect(await state.locked()).toBe(true)
    fake.results.push(new Error('gone'))
    await state.refresh()
    expect(state.features()).toEqual([])
  })

  it('unlocks, or says why not', async () => {
    const fake = new FakeRun()
    const state = createHelperState(createHelper(fake.run))
    fake.results.push(reply({ ok: true, unlocked: true }))
    await state.unlock()
    fake.results.push(reply({ ok: true, unlocked: false }))
    expect(await codeOf(state.unlock())).toBe('unlock_failed')
    fake.results.push(new Error('gone'))
    expect(await codeOf(state.unlock())).toBe('no_helper')
  })
})
