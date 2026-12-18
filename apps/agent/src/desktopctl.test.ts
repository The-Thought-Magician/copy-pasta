import { FEATURES_HINT, fromBase64Url, type PhoneMessage, SCREEN_PART } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { makeRig, type Phone, type Rig } from '../test/rig.ts'
import { DesktopError } from './desktop.ts'
import { PathError } from './paths.ts'

const MIN = 60_000
const ALL = ['status', 'link', 'screen', 'input', 'input.mods', 'open.path']

async function setup(features: readonly string[] = ALL) {
  const rig = await makeRig({ features })
  const phone = await rig.addDevice()
  await phone.ready()
  expect(await phone.next()).toEqual(FEATURES_HINT)
  return { rig, phone }
}

async function answerTo(phone: Phone, re: string) {
  for (let turn = 0; turn < 20; turn++) {
    const message = await phone.next()
    if ('re' in message && message.re === re) return message
  }
  throw new Error('no answer')
}

function closed(rig: Rig, phone: Phone): boolean {
  return rig.published.some((p) => p.conn === phone.key && p.message.event === 'close')
}

async function picture(phone: Phone, re = 's') {
  await phone.sendMessage({ t: 'screen.get', re })
  return phone.nextOfKind('screen.image')
}

describe('screen', () => {
  it('sends the picture in parts, then its size and where the desktop sits', async () => {
    const { rig, phone } = await setup()
    rig.laptop.shotBytes = SCREEN_PART * 2 + 5
    await phone.sendMessage({ t: 'screen.get', re: 's' })
    const parts = [await phone.next(), await phone.next(), await phone.next()]
    expect(parts.map((part) => part.t)).toEqual(['screen.part', 'screen.part', 'screen.part'])
    expect(parts).toMatchObject([
      { shot: 's', index: 0 },
      { shot: 's', index: 1 },
      { shot: 's', index: 2 },
    ])
    const sizes = parts.map((part) =>
      part.t === 'screen.part' ? fromBase64Url(part.data).length : 0,
    )
    expect(sizes).toEqual([SCREEN_PART, SCREEN_PART, 5])
    expect(await phone.next()).toEqual({
      t: 'screen.image',
      re: 's',
      parts: 3,
      bytes: SCREEN_PART * 2 + 5,
      ...rig.laptop.shotValue,
    })
    expect(rig.lines).toContain('screen.sent device="My Pixel"')
  })

  it('sends a small picture in one part', async () => {
    const { phone } = await setup()
    expect(await picture(phone)).toMatchObject({ parts: 1, bytes: 10 })
  })

  it('answers an error in plain words, and sends no part, when the desktop is locked', async () => {
    const { rig, phone } = await setup()
    rig.laptop.shotFailure = new DesktopError('desktop_locked')
    await phone.sendMessage({ t: 'screen.get', re: 's' })
    expect(await answerTo(phone, 's')).toMatchObject({
      t: 'error',
      code: 'desktop_locked',
      message: expect.stringContaining('locked'),
    })
    expect(rig.published.map((p) => JSON.stringify(p.message))).not.toContain('screen.part')
  })

  it('answers failed and logs only a code for another failure', async () => {
    const { rig, phone } = await setup()
    rig.laptop.shotFailure = Object.assign(new Error('secret text'), { code: 'EBROKEN' })
    await phone.sendMessage({ t: 'screen.get', re: 's' })
    expect(await answerTo(phone, 's')).toMatchObject({ code: 'failed' })
    expect(rig.lines).toContain('screen.failed code=EBROKEN')
    expect(rig.lines.join('\n')).not.toContain('secret text')
    expect(closed(rig, phone)).toBe(false)
  })

  it('answers failed when the picture needs more parts than the limit', async () => {
    const { rig, phone } = await setup()
    rig.laptop.shotBytes = SCREEN_PART * 8 + 1
    await phone.sendMessage({ t: 'screen.get', re: 's' })
    expect(await answerTo(phone, 's')).toMatchObject({ code: 'failed' })
  })

  it('does not count as use of the phone', async () => {
    const { rig, phone } = await setup()
    rig.timers.advance(10 * MIN)
    await picture(phone)
    rig.timers.advance(10 * MIN)
    expect(rig.agent.devices()[0]?.unlocked).toBe(false)
  })

  it('drops the picture when the unlock ends while it is being read', async () => {
    const { rig, phone } = await setup()
    let release: () => void = () => undefined
    let started: () => void = () => undefined
    const reading = new Promise<void>((resolve) => {
      started = resolve
    })
    const capture = rig.laptop.desktop.capture
    rig.laptop.desktop.capture = async () => {
      started()
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return capture()
    }
    await phone.sendMessage({ t: 'screen.get', re: 'a' })
    await reading
    rig.timers.advance(16 * MIN)
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: false })
    release()
    await phone.sendMessage({ t: 'clip.get', re: 'x' })
    expect(await phone.next()).toMatchObject({ code: 'locked', re: 'x' })
    expect(JSON.stringify(rig.published.map((entry) => entry.message))).not.toContain('screen.')
  })

  it('drops the remaining parts and the end when the unlock ends between parts', async () => {
    const { rig, phone } = await setup()
    rig.laptop.shotBytes = SCREEN_PART * 3
    const capture = rig.laptop.desktop.capture
    rig.laptop.desktop.capture = async () => {
      const shot = await capture()
      const subarray = shot.jpeg.subarray.bind(shot.jpeg)
      let calls = 0
      shot.jpeg.subarray = (start, end) => {
        calls += 1
        // The unlock runs out right after the first part is cut.
        if (calls === 2) rig.timers.advance(16 * MIN)
        return subarray(start, end)
      }
      return shot
    }
    await phone.sendMessage({ t: 'screen.get', re: 'a' })
    expect(await phone.next()).toMatchObject({ t: 'screen.part', index: 0 })
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: false })
    expect(JSON.stringify(rig.published.map((entry) => entry.message))).not.toContain(
      'screen.image',
    )
  })
})

describe('input', () => {
  it('needs a picture before a tap, so the point can be mapped', async () => {
    const { rig, phone } = await setup()
    await phone.sendMessage({ t: 'input.mouse', re: 'm', action: 'click', x: 1, y: 1 })
    expect(await answerTo(phone, 'm')).toMatchObject({ code: 'no_screen' })
    expect(rig.laptop.actions).toEqual([])
  })

  it('passes the request and the geometry of the last picture, then answers ok', async () => {
    const { rig, phone } = await setup()
    await picture(phone)
    await phone.sendMessage({ t: 'input.mouse', re: 'm', action: 'double', x: 5, y: 6 })
    expect(await answerTo(phone, 'm')).toEqual({ t: 'ok', re: 'm' })
    expect(rig.laptop.actions).toEqual([
      { t: 'input.mouse', re: 'm', action: 'double', x: 5, y: 6 },
    ])
    expect(rig.laptop.actionGeometry).toEqual([rig.laptop.shotValue])
    expect(rig.lines).toContain('input.done kind=input.mouse device="My Pixel"')
  })

  it('clicks with keys held when the laptop listed input.mods, and logs only the kind', async () => {
    const { rig, phone } = await setup()
    await picture(phone)
    const click: PhoneMessage = {
      t: 'input.click',
      re: 'c',
      action: 'right',
      x: 5,
      y: 6,
      mods: ['shift', 'ctrl'],
    }
    await phone.sendMessage(click)
    expect(await answerTo(phone, 'c')).toEqual({ t: 'ok', re: 'c' })
    expect(rig.laptop.actions).toEqual([click])
    expect(rig.lines).toContain('input.done kind=input.click device="My Pixel"')
    expect(rig.lines.join('\n')).not.toMatch(/shift/)
  })

  it('needs a picture before a click with keys held', async () => {
    const { rig, phone } = await setup()
    await phone.sendMessage({ t: 'input.click', re: 'c', action: 'click', x: 1, y: 1, mods: [] })
    expect(await answerTo(phone, 'c')).toMatchObject({ code: 'no_screen' })
    expect(rig.laptop.actions).toEqual([])
  })

  it('refuses a click with keys held when input.mods is not listed, or the desktop cannot', async () => {
    const { rig, phone } = await setup(['status', 'link', 'screen', 'input'])
    await picture(phone)
    const click: PhoneMessage = {
      t: 'input.click',
      re: 'c',
      action: 'click',
      x: 1,
      y: 1,
      mods: ['shift'],
    }
    await phone.sendMessage(click)
    expect(await answerTo(phone, 'c')).toMatchObject({ code: 'unsupported' })
    const { rig: other, phone: second } = await setup()
    await picture(second)
    delete (other.laptop.desktop as { click?: unknown }).click
    await second.sendMessage(click)
    expect(await answerTo(second, 'c')).toMatchObject({ code: 'unsupported' })
    expect(rig.laptop.actions).toEqual([])
    expect(other.laptop.actions).toEqual([])
  })

  it('types and presses keys without a picture, and logs neither the text nor the keys', async () => {
    const { rig, phone } = await setup()
    await phone.sendMessage({ t: 'input.text', re: 't', text: 'hunter2 + ^ %' })
    expect(await answerTo(phone, 't')).toEqual({ t: 'ok', re: 't' })
    await phone.sendMessage({ t: 'input.keys', re: 'k', key: 'c', mods: ['ctrl'] })
    expect(await answerTo(phone, 'k')).toEqual({ t: 'ok', re: 'k' })
    expect(rig.laptop.actionGeometry).toEqual([undefined, undefined])
    expect(rig.lines.join('\n')).not.toMatch(/hunter2|ctrl/)
  })

  it('counts as use of the phone', async () => {
    const { rig, phone } = await setup()
    for (let i = 0; i < 3; i++) {
      rig.timers.advance(10 * MIN)
      await phone.sendMessage({ t: 'input.keys', re: `k${i}`, key: 'esc', mods: [] })
      await answerTo(phone, `k${i}`)
    }
    expect(rig.agent.devices()[0]?.unlocked).toBe(true)
  })

  it('forgets the picture when the phone locks and unlocks', async () => {
    const { rig, phone } = await setup()
    await picture(phone)
    await phone.sendMessage({ t: 'lock' })
    await phone.nextOfKind('state')
    await phone.unlock({ counter: 2 })
    await phone.sendMessage({ t: 'input.mouse', re: 'm', action: 'click', x: 1, y: 1 })
    expect(await answerTo(phone, 'm')).toMatchObject({ code: 'no_screen' })
    expect(rig.laptop.actions).toEqual([])
  })

  it.each([
    ['input_blocked', 'blocked'],
    ['out_of_range', 'outside'],
  ] as const)('tells the phone about %s in plain words', async (code, word) => {
    const { rig, phone } = await setup()
    rig.laptop.actionFailure = new DesktopError(code)
    await phone.sendMessage({ t: 'input.keys', re: 'k', key: 'esc', mods: [] })
    const reply = await answerTo(phone, 'k')
    expect(reply).toMatchObject({ t: 'error', code })
    expect(JSON.stringify(reply)).toContain(word)
    expect(closed(rig, phone)).toBe(false)
  })

  it('answers failed and logs only a code for another failure', async () => {
    const { rig, phone } = await setup()
    rig.laptop.actionFailure = Object.assign(new Error('typed secret'), { code: 'EBROKEN' })
    await phone.sendMessage({ t: 'input.text', re: 't', text: 'typed secret' })
    expect(await answerTo(phone, 't')).toMatchObject({ code: 'failed' })
    expect(rig.lines).toContain('input.failed code=EBROKEN')
    expect(rig.lines.join('\n')).not.toContain('typed secret')
  })
})

describe('open a path', () => {
  it('opens the path and a place, answers ok and logs only that it happened', async () => {
    const { rig, phone } = await setup()
    await phone.sendMessage({ t: 'open.path', re: 'p', path: 'C:\\Users\\me\\Private notes' })
    expect(await answerTo(phone, 'p')).toEqual({ t: 'ok', re: 'p' })
    await phone.sendMessage({ t: 'open.place', re: 'q', place: 'downloads' })
    expect(await answerTo(phone, 'q')).toEqual({ t: 'ok', re: 'q' })
    expect(rig.laptop.places).toEqual(['C:\\Users\\me\\Private notes', 'place:downloads'])
    expect(rig.lines).toContain('path.opened device="My Pixel"')
    expect(rig.lines.join('\n')).not.toMatch(/Private|Users/)
  })

  it('counts as use of the phone', async () => {
    const { rig, phone } = await setup()
    for (let i = 0; i < 3; i++) {
      rig.timers.advance(10 * MIN)
      await phone.sendMessage({ t: 'open.place', re: `p${i}`, place: 'home' })
      await answerTo(phone, `p${i}`)
    }
    expect(rig.agent.devices()[0]?.unlocked).toBe(true)
  })

  it('says when there is nothing at the path', async () => {
    const { rig, phone } = await setup()
    rig.laptop.actionFailure = new PathError('not_found')
    await phone.sendMessage({ t: 'open.path', re: 'p', path: '/nope' })
    expect(await answerTo(phone, 'p')).toMatchObject({ code: 'not_found' })
  })

  it('answers failed and logs a code only for another failure', async () => {
    const { rig, phone } = await setup()
    rig.laptop.actionFailure = Object.assign(new Error('/secret/place'), { code: 'EACCES' })
    await phone.sendMessage({ t: 'open.path', re: 'p', path: '/secret/place' })
    expect(await answerTo(phone, 'p')).toMatchObject({ code: 'failed' })
    expect(rig.lines).toContain('path.failed code=EACCES')
    expect(rig.lines.join('\n')).not.toContain('secret')
  })
})

describe('what the laptop did not list', () => {
  const requests: PhoneMessage[] = [
    { t: 'screen.get', re: 'x' },
    { t: 'input.mouse', re: 'x', action: 'click', x: 1, y: 1 },
    { t: 'input.click', re: 'x', action: 'click', x: 1, y: 1, mods: ['shift'] },
    { t: 'input.drag', re: 'x', x: 1, y: 1, toX: 2, toY: 2 },
    { t: 'input.scroll', re: 'x', x: 1, y: 1, steps: 1 },
    { t: 'input.text', re: 'x', text: 'a' },
    { t: 'input.keys', re: 'x', key: 'a', mods: [] },
    { t: 'open.path', re: 'x', path: '/home' },
    { t: 'open.place', re: 'x', place: 'home' },
  ]

  it.each(requests)('refuses $t with unsupported and does nothing', async (request) => {
    const { rig, phone } = await setup(['status', 'link'])
    await phone.sendMessage(request)
    expect(await answerTo(phone, 'x')).toMatchObject({ t: 'error', code: 'unsupported' })
    expect(rig.laptop.shots).toBe(0)
    expect(rig.laptop.actions).toEqual([])
    expect(rig.laptop.places).toEqual([])
  })

  it.each(requests)(
    'refuses $t with unsupported when the laptop has no desktop',
    async (request) => {
      const { rig, phone } = await setup(ALL)
      const { desktop, paths } = rig.laptop as unknown as Record<string, unknown>
      delete (rig.laptop as unknown as Record<string, unknown>).desktop
      delete (rig.laptop as unknown as Record<string, unknown>).paths
      await phone.sendMessage(request)
      expect(await answerTo(phone, 'x')).toMatchObject({ code: 'unsupported' })
      expect(desktop && paths).toBeTruthy()
    },
  )

  it.each(requests)('answers $t from a locked phone with locked', async (request) => {
    const rig = await makeRig({ features: ALL })
    const phone = await rig.addDevice()
    await phone.handshake()
    await phone.sendMessage(request)
    expect(await phone.next()).toMatchObject({ code: 'locked', re: 'x' })
    expect(rig.laptop.shots).toBe(0)
    expect(rig.laptop.actions).toEqual([])
    expect(rig.laptop.places).toEqual([])
  })
})

describe('unlock', () => {
  const WITH = [...ALL, 'unlock']

  it('unlocks the laptop for the owner device and answers ok', async () => {
    const { rig, phone } = await setup(WITH)
    await phone.sendMessage({ t: 'desk.unlock', re: 'u' })
    expect(await answerTo(phone, 'u')).toEqual({ t: 'ok', re: 'u' })
    expect(rig.laptop.unlocks).toBe(1)
    expect(rig.lines).toContain('unlock.done device="My Pixel"')
  })

  it('looks at the helper again before it decides', async () => {
    const { rig, phone } = await setup(ALL)
    rig.laptop.refreshAdds = ['unlock']
    await phone.sendMessage({ t: 'desk.unlock', re: 'u' })
    expect(await answerTo(phone, 'u')).toEqual({ t: 'ok', re: 'u' })
    expect(rig.laptop.refreshes).toBe(1)
  })

  it('refuses a device that is not the owner with forbidden, and does not unlock', async () => {
    const { rig, phone } = await setup(WITH)
    rig.timers.advance(1000)
    const other = await rig.addDevice('Second phone')
    await other.ready()
    expect(await other.next()).toEqual(FEATURES_HINT)
    await other.sendMessage({ t: 'desk.unlock', re: 'u' })
    expect(await answerTo(other, 'u')).toMatchObject({ t: 'error', code: 'forbidden' })
    expect(rig.laptop.unlocks).toBe(0)
    await phone.sendMessage({ t: 'desk.unlock', re: 'o' })
    expect(await answerTo(phone, 'o')).toEqual({ t: 'ok', re: 'o' })
  })

  it('answers unsupported when unlock is not listed', async () => {
    const { rig, phone } = await setup(ALL)
    await phone.sendMessage({ t: 'desk.unlock', re: 'u' })
    expect(await answerTo(phone, 'u')).toMatchObject({ t: 'error', code: 'unsupported' })
    expect(rig.laptop.unlocks).toBe(0)
  })

  it('answers unsupported when the laptop has no unlock at all', async () => {
    const { rig, phone } = await setup(WITH)
    Object.assign(rig.laptop, { unlock: undefined })
    await phone.sendMessage({ t: 'desk.unlock', re: 'u' })
    expect(await answerTo(phone, 'u')).toMatchObject({ t: 'error', code: 'unsupported' })
  })

  it('says in plain words why it did not unlock, and logs no more than the kind', async () => {
    const { rig, phone } = await setup(WITH)
    rig.laptop.unlockFailure = new DesktopError('unlock_failed')
    await phone.sendMessage({ t: 'desk.unlock', re: 'u' })
    expect(await answerTo(phone, 'u')).toMatchObject({ code: 'unlock_failed' })
    rig.laptop.unlockFailure = Object.assign(new Error('pin 1234'), { code: 'EBROKEN' })
    await phone.sendMessage({ t: 'desk.unlock', re: 'v' })
    expect(await answerTo(phone, 'v')).toMatchObject({ code: 'failed' })
    expect(rig.lines).toContain('unlock.failed code=EBROKEN')
    expect(rig.lines.join('\n')).not.toContain('1234')
  })

  it('is refused while the phone is locked', async () => {
    const rig = await makeRig({ features: WITH })
    const phone = await rig.addDevice()
    await phone.handshake()
    await phone.sendMessage({ t: 'desk.unlock', re: 'u' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked' })
    expect(rig.laptop.unlocks).toBe(0)
  })
})

describe('the lock state', () => {
  const WITH = [...ALL, 'unlock', 'unlock.state']

  it('says whether the laptop is locked, and does not log anything', async () => {
    const { rig, phone } = await setup(WITH)
    await phone.sendMessage({ t: 'desk.get', re: 'd' })
    expect(await answerTo(phone, 'd')).toEqual({ t: 'desk.state', re: 'd', locked: true })
    rig.laptop.lockState = false
    await phone.sendMessage({ t: 'desk.get', re: 'e' })
    expect(await answerTo(phone, 'e')).toEqual({ t: 'desk.state', re: 'e', locked: false })
  })

  it('answers unsupported when unlock.state is not listed or the laptop cannot ask', async () => {
    const { rig, phone } = await setup([...ALL, 'unlock'])
    await phone.sendMessage({ t: 'desk.get', re: 'd' })
    expect(await answerTo(phone, 'd')).toMatchObject({ t: 'error', code: 'unsupported' })
    const second = await setup(WITH)
    Object.assign(second.rig.laptop, { locked: undefined })
    await second.phone.sendMessage({ t: 'desk.get', re: 'd' })
    expect(await answerTo(second.phone, 'd')).toMatchObject({ code: 'unsupported' })
    expect(rig.laptop.refreshes).toBe(0)
  })

  it('answers failed when the helper cannot say', async () => {
    const { rig, phone } = await setup(WITH)
    rig.laptop.lockState = undefined
    await phone.sendMessage({ t: 'desk.get', re: 'd' })
    expect(await answerTo(phone, 'd')).toMatchObject({ t: 'error', code: 'failed' })
    rig.laptop.lockState = new Error('gone')
    await phone.sendMessage({ t: 'desk.get', re: 'e' })
    expect(await answerTo(phone, 'e')).toMatchObject({ t: 'error', code: 'failed' })
  })

  it('answers nothing when the unlock ends while the helper is asked', async () => {
    const { rig, phone } = await setup(WITH)
    Object.assign(rig.laptop, {
      locked: async () => {
        rig.timers.advance(16 * MIN)
        return true
      },
    })
    await phone.sendMessage({ t: 'desk.get', re: 'd' })
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: false })
    expect(JSON.stringify(rig.published.map((entry) => entry.message))).not.toContain('desk.state')
  })

  it('is refused while the phone is locked', async () => {
    const rig = await makeRig({ features: WITH })
    const phone = await rig.addDevice()
    await phone.handshake()
    await phone.sendMessage({ t: 'desk.get', re: 'd' })
    expect(await phone.next()).toMatchObject({ t: 'error', code: 'locked' })
  })
})
