import { describe, expect, it } from 'vitest'
import { toBase64Url } from './bytes.ts'
import { SCREEN_PART } from './limits.ts'
import { AgentMessage, PhoneMessage } from './messages.ts'
import { MAX_MONITORS } from './screenlive.ts'

const monitor = { id: 1, left: -1920, top: 0, width: 1920, height: 1080, primary: false, dpi: 96 }
const data = toBase64Url(new Uint8Array([0xff, 0xd8, 0xff]))

describe('monitor and live view messages from the phone', () => {
  it.each([
    { t: 'mon.get', re: 'r1' },
    { t: 'mon.shot', re: 'r1', monitor: null },
    { t: 'mon.shot', re: 'r1', monitor: 2 },
    { t: 'live.start', re: 'r1', monitor: MAX_MONITORS },
    { t: 'live.stop', re: 'r1' },
    { t: 'live.ack', frame: 7 },
    { t: 'desk.get', re: 'r1' },
  ])('accepts %j', (message) => {
    expect(PhoneMessage.parse(message)).toEqual(message)
  })

  it.each([
    { t: 'mon.get', re: 'r1', extra: 1 },
    { t: 'desk.get', re: 'r1', extra: 1 },
    { t: 'desk.get' },
    { t: 'mon.shot', re: 'r1' },
    { t: 'mon.shot', re: 'r1', monitor: 0 },
    { t: 'mon.shot', re: 'r1', monitor: MAX_MONITORS + 1 },
    { t: 'mon.shot', re: 'r1', monitor: 1.5 },
    { t: 'live.start', re: 'r1', monitor: 'all' },
    { t: 'live.ack', frame: 0 },
    { t: 'live.ack', frame: 1, re: 'r1' },
    { t: 'live.stop' },
  ])('refuses %j', (message) => {
    expect(PhoneMessage.safeParse(message).success).toBe(false)
  })
})

describe('monitor and live view messages from the laptop', () => {
  it.each([
    { t: 'mon.list', re: 'r1', monitors: [monitor] },
    { t: 'live.part', frame: 3, index: 0, data },
    { t: 'live.image', frame: 3, parts: 1, bytes: 3, width: 1600, height: 900 },
    { t: 'live.end', reason: 'locked' },
    { t: 'desk.state', re: 'r1', locked: false },
  ])('accepts %j', (message) => {
    expect(AgentMessage.parse(message)).toEqual(message)
  })

  it.each([
    { t: 'mon.list', re: 'r1', monitors: [] },
    { t: 'mon.list', re: 'r1', monitors: [{ ...monitor, extra: 1 }] },
    { t: 'mon.list', re: 'r1', monitors: [{ ...monitor, dpi: 0 }] },
    { t: 'mon.list', re: 'r1', monitors: Array.from({ length: 17 }, () => monitor) },
    { t: 'live.part', frame: 3, index: 8, data },
    { t: 'live.part', frame: 3, index: 0, data: '' },
    { t: 'live.part', frame: 3, index: 0, data: 'a'.repeat(Math.ceil((SCREEN_PART * 4) / 3) + 8) },
    { t: 'live.part', frame: 3, index: 0, data: '*' },
    { t: 'live.image', frame: 3, parts: 1, bytes: 3, width: 1601, height: 900, re: 'x' },
    { t: 'live.end', reason: 'Locked now' },
    { t: 'desk.state', re: 'r1' },
    { t: 'desk.state', re: 'r1', locked: 'yes' },
    { t: 'desk.state', re: 'r1', locked: true, extra: 1 },
  ])('refuses %j', (message) => {
    expect(AgentMessage.safeParse(message).success).toBe(false)
  })
})
