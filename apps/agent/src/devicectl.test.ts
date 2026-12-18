import type { AgentMessage } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { FakeTerminals } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { createDeviceControl, deviceFeatures } from './devicectl.ts'
import { openDevices } from './store.ts'

const self = { id: 'a', name: 'My Pixel' }

async function setup() {
  const sent: AgentMessage[] = []
  const control = createDeviceControl({
    terminals: new FakeTerminals(),
    devices: await openDevices(await scratchDir()),
    self,
    post: async (message) => {
      sent.push(message)
    },
  })
  return { sent, control }
}

describe('a laptop with no roster and no log', () => {
  it('lists no feature', () => {
    expect(deviceFeatures({})).toEqual([])
  })

  it.each([
    { t: 'dev.get', re: 'r' },
    { t: 'dev.disconnect', re: 'r', id: 'b' },
    { t: 'dev.remove', re: 'r', id: 'b' },
    { t: 'term.who', re: 'r' },
    { t: 'activity.get', re: 'r' },
  ] as const)('refuses %j as unsupported', async (message) => {
    const { sent, control } = await setup()
    await control.handle(message)
    expect(sent).toEqual([
      { t: 'error', code: 'unsupported', message: 'this laptop cannot do that', re: 'r' },
    ])
  })
})
