import { z } from 'zod'
import { fromBase64Url } from './bytes.ts'
import { MAX_SCREEN_HEIGHT, MAX_SCREEN_PARTS, MAX_SCREEN_WIDTH, SCREEN_PART } from './limits.ts'

// Messages of the features `screen.monitors` and `screen.live`. See docs/protocol.md, "Monitors and live view".
const re = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

export const MAX_MONITORS = 16
export const FEATURE_MONITORS = 'screen.monitors'
export const FEATURE_LIVE = 'screen.live'
// The laptop can say whether it is locked. Separate from `unlock`: an older helper unlocks but cannot tell.
export const FEATURE_DESK_STATE = 'unlock.state'

// One part of a picture, base64url, as `screen.part` and `live.part` carry it.
export const screenPart = z.string().refine((text) => {
  try {
    const size = fromBase64Url(text).length
    return size >= 1 && size <= SCREEN_PART
  } catch {
    return false
  }
})

// A monitor to look at: 1 and up as `mon.list` numbers them, or null for the whole desktop.
const monitor = z.number().int().min(1).max(MAX_MONITORS).nullable()
const frame = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
const pixels = z.number().int().min(-100_000).max(100_000)
const size = z.number().int().min(1).max(100_000)

const monitorInfo = z.strictObject({
  id: z.number().int().min(1).max(MAX_MONITORS),
  left: pixels,
  top: pixels,
  width: size,
  height: size,
  primary: z.boolean(),
  dpi: z.number().int().min(24).max(1000),
})

export const screenLivePhoneMessages = [
  z.strictObject({ t: z.literal('mon.get'), re }),
  z.strictObject({ t: z.literal('mon.shot'), re, monitor }),
  z.strictObject({ t: z.literal('live.start'), re, monitor }),
  z.strictObject({ t: z.literal('live.stop'), re }),
  z.strictObject({ t: z.literal('live.ack'), frame }),
  z.strictObject({ t: z.literal('desk.get'), re }),
] as const

export const screenLiveAgentMessages = [
  z.strictObject({ t: z.literal('desk.state'), re, locked: z.boolean() }),
  z.strictObject({
    t: z.literal('mon.list'),
    re,
    monitors: z.array(monitorInfo).min(1).max(MAX_MONITORS),
  }),
  // A frame of the live view: the parts come first, then `live.image` says it is whole. None has an `re`.
  z.strictObject({
    t: z.literal('live.part'),
    frame,
    index: z
      .number()
      .int()
      .min(0)
      .max(MAX_SCREEN_PARTS - 1),
    data: screenPart,
  }),
  z.strictObject({
    t: z.literal('live.image'),
    frame,
    parts: z.number().int().min(1).max(MAX_SCREEN_PARTS),
    bytes: z
      .number()
      .int()
      .min(1)
      .max(SCREEN_PART * MAX_SCREEN_PARTS),
    width: z.number().int().min(1).max(MAX_SCREEN_WIDTH),
    height: z.number().int().min(1).max(MAX_SCREEN_HEIGHT),
  }),
  // The laptop ended a live view that the phone had asked for. `reason` is a short word such as `locked`.
  z.strictObject({ t: z.literal('live.end'), reason: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/) }),
] as const
