import { FEATURES_HINT, type PhoneMessage } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { makeRig, type Phone, type Rig } from '../test/rig.ts'
import { DesktopError } from './desktop.ts'

const MIN = 60_000
const FEATURES = ['status', 'screen', 'input', 'screen.monitors', 'screen.live']

async function setup(features: readonly string[] = FEATURES) {
  const rig = await makeRig({ features, activity: true })
  const phone = await rig.addDevice()
  await phone.ready()
  expect(await phone.next()).toEqual(FEATURES_HINT)
  return { rig, phone }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

// Runs the agent's timers and lets what they start finish.
async function run(rig: Rig, ms: number) {
  rig.timers.advance(ms)
  await flush()
  await flush()
}

const viewed = (rig: Rig) =>
  rig.activity?.list().filter((entry) => entry.action === 'screen.viewed') ?? []

// The agent handles a phone's messages in order, so its answer to a later one shows that the acknowledgement is in.
async function ack(phone: Phone, frame: number) {
  await phone.sendMessage({ t: 'live.ack', frame })
  await phone.sendMessage({ t: 'mon.get', re: 'barrier' })
  await phone.nextOfKind('mon.list')
}

async function expectError(phone: Phone, message: PhoneMessage, code: string) {
  await phone.sendMessage(message)
  expect(await phone.nextOfKind('error')).toMatchObject({ code })
}

describe('the monitor list', () => {
  it('lists the monitors with where they are and how sharp', async () => {
    const { rig, phone } = await setup()
    await phone.sendMessage({ t: 'mon.get', re: 'm' })
    expect(await phone.nextOfKind('mon.list')).toEqual({
      t: 'mon.list',
      re: 'm',
      monitors: rig.laptop.monitorList,
    })
  })

  it('is a read: it does not extend the unlock', async () => {
    const { rig, phone } = await setup()
    rig.timers.advance(10 * MIN)
    await phone.sendMessage({ t: 'mon.get', re: 'm' })
    await phone.nextOfKind('mon.list')
    rig.timers.advance(10 * MIN)
    expect(rig.agent.devices()[0]?.unlocked).toBe(false)
  })

  it('answers unsupported without the feature, or when the desktop cannot list them', async () => {
    const without = await setup(['screen', 'input'])
    await expectError(without.phone, { t: 'mon.get', re: 'm' }, 'unsupported')
    const bare = await setup()
    Reflect.deleteProperty(bare.rig.laptop.desktop, 'monitors')
    await expectError(bare.phone, { t: 'mon.get', re: 'm' }, 'unsupported')
  })

  it('answers the error of the desktop in plain words', async () => {
    const { rig, phone } = await setup()
    rig.laptop.monitorFailure = new DesktopError('no_desktop')
    await expectError(phone, { t: 'mon.get', re: 'm' }, 'no_desktop')
  })

  it('drops the list when the unlock ends while it is being read', async () => {
    const { rig, phone } = await setup()
    rig.laptop.desktop.monitors = async () => {
      rig.timers.advance(16 * MIN)
      return rig.laptop.monitorList
    }
    await phone.sendMessage({ t: 'mon.get', re: 'm' })
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: false })
    expect(JSON.stringify(rig.published.map((entry) => entry.message))).not.toContain('mon.')
  })
})

describe('a picture of one monitor', () => {
  it('asks the desktop for that monitor, and for all of them with null', async () => {
    const { rig, phone } = await setup()
    await phone.sendMessage({ t: 'mon.shot', re: 'a', monitor: 2 })
    expect(await phone.nextOfKind('screen.image')).toMatchObject({ re: 'a', parts: 1 })
    await phone.sendMessage({ t: 'mon.shot', re: 'b', monitor: null })
    await phone.nextOfKind('screen.image')
    expect(rig.laptop.shotMonitors).toEqual([2, undefined])
  })

  it('keeps the part of the desktop it shows for the taps, and does not send it', async () => {
    const { rig, phone } = await setup()
    const area = { left: -1920, top: 0, width: 1920, height: 1080 }
    rig.laptop.shotArea = area
    await phone.sendMessage({ t: 'mon.shot', re: 'a', monitor: 2 })
    const image = await phone.nextOfKind('screen.image')
    expect(image).not.toHaveProperty('area')
    await phone.sendMessage({ t: 'input.mouse', re: 'c', action: 'click', x: 1, y: 1 })
    await phone.nextOfKind('ok')
    expect(rig.laptop.actionGeometry[0]).toMatchObject({ area, width: 1600 })
  })

  it('counts as one view in the log, like a plain picture', async () => {
    const { rig, phone } = await setup()
    await phone.sendMessage({ t: 'mon.shot', re: 'a', monitor: 1 })
    await phone.nextOfKind('screen.image')
    expect(viewed(rig).map((entry) => entry.detail)).toEqual([''])
  })

  it('answers the error of the desktop, for instance a monitor that went away', async () => {
    const { rig, phone } = await setup()
    rig.laptop.shotFailure = new DesktopError('no_monitor')
    await expectError(phone, { t: 'mon.shot', re: 'a', monitor: 2 }, 'no_monitor')
  })

  it('answers unsupported without the feature, or when the desktop has no monitor list', async () => {
    const without = await setup(['screen', 'input'])
    await expectError(without.phone, { t: 'mon.shot', re: 'a', monitor: 2 }, 'unsupported')
    const bare = await setup()
    Reflect.deleteProperty(bare.rig.laptop.desktop, 'monitors')
    await expectError(bare.phone, { t: 'mon.shot', re: 'a', monitor: null }, 'unsupported')
    expect(bare.rig.laptop.shots).toBe(0)
  })

  it('still answers a plain screen.get with the whole desktop', async () => {
    const { rig, phone } = await setup()
    await phone.sendMessage({ t: 'screen.get', re: 'a' })
    await phone.nextOfKind('screen.image')
    expect(rig.laptop.shotMonitors).toEqual([undefined])
  })
})

describe('the live view', () => {
  async function started(monitor: number | null = null) {
    const rig = await setup()
    rig.rig.laptop.frames.push(100)
    await rig.phone.sendMessage({ t: 'live.start', re: 'l', monitor })
    expect(await rig.phone.nextOfKind('ok')).toEqual({ t: 'ok', re: 'l' })
    return rig
  }

  it('sends a frame when the screen changed, and none when it did not', async () => {
    const { rig, phone } = await started()
    await run(rig, 0)
    expect(await phone.nextOfKind('live.part')).toMatchObject({ frame: 1, index: 0 })
    expect(await phone.nextOfKind('live.image')).toEqual({
      t: 'live.image',
      frame: 1,
      parts: 1,
      bytes: 100,
      width: 800,
      height: 450,
    })
    await ack(phone, 1)
    await run(rig, 400)
    await run(rig, 400)
    expect(rig.laptop.looks).toHaveLength(3)
    await phone.sendMessage({ t: 'live.stop', re: 's' })
    expect(await phone.next()).toEqual({ t: 'ok', re: 's' })
  })

  it('looks at the monitor the phone chose', async () => {
    const { rig } = await started(2)
    await run(rig, 0)
    expect(rig.laptop.looks[0]).toMatchObject({ monitor: 2, quality: 70, maxWidth: 1600 })
  })

  it('places the taps on the frame the phone has shown', async () => {
    const { rig, phone } = await started()
    await run(rig, 0)
    await phone.nextOfKind('live.image')
    await phone.sendMessage({ t: 'input.mouse', re: 'c', action: 'click', x: 1, y: 1 })
    expect(await phone.nextOfKind('error')).toMatchObject({ code: 'no_screen' })
    await phone.sendMessage({ t: 'live.ack', frame: 1 })
    await phone.sendMessage({ t: 'input.mouse', re: 'd', action: 'click', x: 1, y: 1 })
    await phone.nextOfKind('ok')
    expect(rig.laptop.actionGeometry.at(-1)).toMatchObject({ width: 800, height: 450 })
  })

  it('does not extend the unlock, whatever the phone acknowledges', async () => {
    const { rig, phone } = await started()
    await run(rig, 0)
    await phone.nextOfKind('live.image')
    await phone.sendMessage({ t: 'live.ack', frame: 1 })
    await run(rig, 10 * MIN)
    await phone.sendMessage({ t: 'live.ack', frame: 1 })
    await phone.sendMessage({ t: 'live.stop', re: 's' })
    await phone.nextOfKind('ok')
    rig.timers.advance(10 * MIN)
    expect(rig.agent.devices()[0]?.unlocked).toBe(false)
  })

  it('stops on request, and writes one entry with how long it ran', async () => {
    const { rig, phone } = await started()
    await run(rig, 0)
    await phone.nextOfKind('live.image')
    await ack(phone, 1)
    await run(rig, 400)
    await run(rig, 30_000)
    await phone.sendMessage({ t: 'live.stop', re: 's' })
    expect(await phone.nextOfKind('ok')).toEqual({ t: 'ok', re: 's' })
    const looks = rig.laptop.looks.length
    await run(rig, 10_000)
    expect(rig.laptop.looks).toHaveLength(looks)
    expect(viewed(rig).map((entry) => entry.detail)).toEqual(['live 30 s'])
    expect(rig.lines.some((line) => line.startsWith('live.ended seconds=30'))).toBe(true)
  })

  it('stops when the phone locks, and when it goes away', async () => {
    const locked = await started()
    await run(locked.rig, 0)
    await locked.phone.sendMessage({ t: 'lock' })
    await locked.phone.nextOfKind('state')
    expect(viewed(locked.rig)).toHaveLength(1)
    const gone = await started()
    await run(gone.rig, 0)
    gone.phone.close()
    await flush()
    expect(viewed(gone.rig)).toHaveLength(1)
  })

  it('stops when the unlock runs out, without sending anything', async () => {
    const { rig, phone } = await started()
    await run(rig, 0)
    await phone.nextOfKind('live.image')
    await ack(phone, 1)
    await run(rig, 16 * MIN)
    expect(viewed(rig)).toHaveLength(1)
    expect(await phone.next()).toMatchObject({ t: 'state', unlocked: false })
    const looks = rig.laptop.looks.length
    await run(rig, 10_000)
    expect(rig.laptop.looks).toHaveLength(looks)
  })

  it('tells the phone when the desktop cannot be seen any more', async () => {
    const { rig, phone } = await started()
    rig.laptop.frames.length = 0
    rig.laptop.frames.push(new DesktopError('desktop_locked'))
    await run(rig, 0)
    expect(await phone.nextOfKind('live.end')).toEqual({ t: 'live.end', reason: 'desktop_locked' })
  })

  it('answers unsupported without the feature, without a watching desktop, and for a monitor without that feature', async () => {
    const without = await setup(['screen', 'input', 'screen.monitors'])
    await expectError(without.phone, { t: 'live.start', re: 'l', monitor: null }, 'unsupported')
    const bare = await setup()
    Reflect.deleteProperty(bare.rig.laptop.desktop, 'watch')
    await expectError(bare.phone, { t: 'live.start', re: 'l', monitor: null }, 'unsupported')
    const nothing = await setup(['screen', 'input', 'screen.live'])
    await expectError(nothing.phone, { t: 'live.start', re: 'l', monitor: 2 }, 'unsupported')
    await nothing.phone.sendMessage({ t: 'live.start', re: 'm', monitor: null })
    expect(await nothing.phone.nextOfKind('ok')).toEqual({ t: 'ok', re: 'm' })
  })

  it('moves to another monitor without a second entry in the log', async () => {
    const { rig, phone } = await started(1)
    await run(rig, 0)
    await phone.nextOfKind('live.image')
    rig.laptop.frames.push(120)
    await phone.sendMessage({ t: 'live.start', re: 'm', monitor: 2 })
    await phone.nextOfKind('ok')
    await run(rig, 0)
    const second = await phone.nextOfKind('live.image')
    expect(second).toMatchObject({ frame: 2, bytes: 120 })
    await phone.sendMessage({ t: 'live.stop', re: 's' })
    await phone.nextOfKind('ok')
    expect(viewed(rig)).toHaveLength(1)
  })

  it('never logs what the frames showed', async () => {
    const { rig, phone } = await started()
    await run(rig, 0)
    await phone.nextOfKind('live.image')
    await phone.sendMessage({ t: 'live.stop', re: 's' })
    await phone.nextOfKind('ok')
    expect(rig.lines.join('\n')).not.toMatch(/jpeg|data=/)
  })
})
