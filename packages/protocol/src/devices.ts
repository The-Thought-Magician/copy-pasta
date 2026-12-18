import { z } from 'zod'
import { deviceIdSchema, idSchema } from './schemas.ts'

// Messages of the features `devices`, `devices.manage`, `term.owner` and `activity`. See docs/protocol.md, "Devices and activity".
const re = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const deviceName = z.string().max(64)
// A pattern and not an enum, so that a newer laptop can log an action an older phone does not know.
const action = z.string().regex(/^[a-z][a-z0-9.-]{0,31}$/)

export const MAX_DEVICES = 64
export const MAX_ACTIVITY = 200
export const MAX_DETAIL = 100

const deviceInfo = z.strictObject({
  id: deviceIdSchema,
  name: deviceName,
  online: z.boolean(),
  unlocked: z.boolean(),
  seen: z.number().int().min(0).nullable(),
  owner: z.boolean(),
})

const activityEntry = z.strictObject({
  at: z.number().int().min(0),
  id: deviceIdSchema,
  name: deviceName,
  action,
  detail: z.string().max(MAX_DETAIL),
})

export const devicePhoneMessages = [
  z.strictObject({ t: z.literal('dev.get'), re }),
  z.strictObject({ t: z.literal('dev.disconnect'), re, id: deviceIdSchema }),
  z.strictObject({ t: z.literal('dev.remove'), re, id: deviceIdSchema }),
  z.strictObject({ t: z.literal('term.who'), re }),
  z.strictObject({ t: z.literal('activity.get'), re, device: deviceIdSchema.optional() }),
] as const

export const deviceAgentMessages = [
  z.strictObject({
    t: z.literal('dev.list'),
    re,
    self: deviceIdSchema,
    devices: z.array(deviceInfo).max(MAX_DEVICES),
  }),
  z.strictObject({
    t: z.literal('term.owners'),
    re,
    owners: z.array(z.strictObject({ id: idSchema, by: deviceName.nullable() })).max(64),
  }),
  z.strictObject({
    t: z.literal('activity.list'),
    re,
    entries: z.array(activityEntry).max(MAX_ACTIVITY),
  }),
] as const

export const FEATURE_DEVICES = 'devices'
export const FEATURE_MANAGE = 'devices.manage'
export const FEATURE_TERM_OWNER = 'term.owner'
export const FEATURE_ACTIVITY = 'activity'

// The action names of the activity log. A later feature adds one name here and one line where it happens.
export const ACTIONS = {
  paired: 'paired',
  unlocked: 'unlocked',
  locked: 'locked',
  connected: 'connected',
  disconnected: 'disconnected',
  terminalOpened: 'terminal.opened',
  terminalClosed: 'terminal.closed',
  fileSent: 'file.sent',
  fileReceived: 'file.received',
  clipboardRead: 'clip.read',
  clipboardWritten: 'clip.written',
  clipboardHistory: 'clip.history',
  linkOpened: 'link.opened',
  power: 'power',
  dropped: 'dropped',
  removed: 'removed',
  // The screen, input and open-path features.
  screenViewed: 'screen.viewed',
  clickSent: 'click.sent',
  keysSent: 'keys.sent',
  textTyped: 'text.typed',
  laptopUnlocked: 'laptop.unlocked',
  pathOpened: 'path.opened',
  // Reserved for features that are not built yet.
  notification: 'notification',
  approval: 'approval',
} as const

const LABELS: Record<string, string> = {
  paired: 'paired',
  unlocked: 'unlocked',
  locked: 'locked',
  connected: 'connected',
  disconnected: 'disconnected',
  'terminal.opened': 'opened a terminal',
  'terminal.closed': 'closed a terminal',
  'file.sent': 'sent a file',
  'file.received': 'received a file',
  'clip.read': 'read the clipboard',
  'clip.written': 'wrote the clipboard',
  'clip.history': 'read the clipboard history',
  'link.opened': 'opened a link',
  power: 'power action',
  dropped: 'was disconnected',
  removed: 'was removed',
  'screen.viewed': 'viewed the screen',
  'click.sent': 'sent a click',
  'keys.sent': 'sent keys',
  'text.typed': 'typed text',
  'laptop.unlocked': 'unlocked the laptop',
  'path.opened': 'opened a path',
  notification: 'notification',
  approval: 'approval',
}

// Words for the log, for the phone and for the laptop command. An action this build does not know is shown as it is.
export function describeAction(name: string, detail: string): string {
  const label = LABELS[name] ?? name
  return detail === '' ? label : `${label} (${detail})`
}
