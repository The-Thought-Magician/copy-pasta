import {
  type AgentMessage,
  FEATURE_ACTIVITY,
  FEATURE_DEVICES,
  FEATURE_MANAGE,
  FEATURE_TERM_OWNER,
  MAX_DEVICES,
  type PhoneMessage,
} from '@copy-pasta/protocol'
import type { Activity } from './activity.ts'
import type { DeviceStore } from './store.ts'
import type { Terminals } from './terminals.ts'

export type DeviceInfo = {
  id: string
  name: string
  addedAt: number
  connected: boolean
  unlocked: boolean
  owner: boolean
  lastSeen: number | null
}

// What the agent knows about all devices, for the sessions that have to answer about them.
export type Roster = {
  list(): DeviceInfo[]
  owner(): string | undefined
  // Ends the live session of a device and locks it, so that it has to unlock again. False for an unknown device.
  disconnect(id: string, by: string): boolean
  // The same as `copypasta revoke`. False for an unknown device.
  remove(id: string, by: string): Promise<boolean>
}

export type DeviceMessage = Extract<
  PhoneMessage,
  { t: 'dev.get' | 'dev.disconnect' | 'dev.remove' | 'term.who' | 'activity.get' }
>

type DeviceControlDeps = {
  roster?: Roster | undefined
  activity?: Activity | undefined
  terminals: Terminals
  devices: DeviceStore
  self: { id: string; name: string }
  post(message: AgentMessage): Promise<void>
}

// The feature names of this file. A phone asks only for what is listed. See docs/protocol.md, "Devices and activity".
export function deviceFeatures({
  roster,
  activity,
}: Pick<DeviceControlDeps, 'roster' | 'activity'>): string[] {
  return [
    ...(roster ? [FEATURE_DEVICES, FEATURE_MANAGE, FEATURE_TERM_OWNER] : []),
    ...(activity ? [FEATURE_ACTIVITY] : []),
  ]
}

export function createDeviceControl(deps: DeviceControlDeps) {
  const { roster, activity, terminals, devices, self, post } = deps

  const refuse = (re: string, code: string, message: string) =>
    post({ t: 'error', code, message, re })

  async function manage(message: Extract<DeviceMessage, { t: 'dev.disconnect' | 'dev.remove' }>) {
    const { re, id } = message
    if (!roster) return refuse(re, 'unsupported', 'this laptop cannot do that')
    if (roster.owner() !== self.id || id === self.id) {
      return refuse(re, 'forbidden', 'only the owner device can do that to another device')
    }
    const done = await (message.t === 'dev.disconnect'
      ? roster.disconnect(id, self.name)
      : roster.remove(id, self.name))
    if (done) return post({ t: 'ok', re })
    return refuse(re, 'unknown', 'no such device')
  }

  return {
    async handle(message: DeviceMessage): Promise<void> {
      const { re } = message
      switch (message.t) {
        case 'dev.get': {
          if (!roster) return refuse(re, 'unsupported', 'this laptop cannot do that')
          return post({
            t: 'dev.list',
            re,
            self: self.id,
            devices: roster
              .list()
              .slice(0, MAX_DEVICES)
              .map((info) => ({
                id: info.id,
                name: info.name,
                online: info.connected,
                unlocked: info.unlocked,
                seen: info.lastSeen,
                owner: info.owner,
              })),
          })
        }
        case 'dev.disconnect':
        case 'dev.remove':
          return manage(message)
        case 'term.who': {
          if (!roster) return refuse(re, 'unsupported', 'this laptop cannot do that')
          return post({
            t: 'term.owners',
            re,
            owners: terminals.owners().map(({ id, owner }) => ({
              id,
              by: (owner === undefined ? undefined : devices.get(owner)?.name) ?? null,
            })),
          })
        }
        case 'activity.get': {
          if (!activity) return refuse(re, 'unsupported', 'this laptop cannot do that')
          return post({ t: 'activity.list', re, entries: activity.list(message.device) })
        }
      }
    },
  }
}
