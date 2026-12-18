import { describe, expect, it } from 'vitest'
import { ACTIONS, describeAction } from './devices.ts'

describe('describeAction', () => {
  it('names every action in plain words', () => {
    for (const name of Object.values(ACTIONS)) {
      expect(describeAction(name, '')).not.toBe('')
    }
    expect(describeAction(ACTIONS.fileReceived, '')).toBe('received a file')
  })

  it('adds the detail in brackets', () => {
    expect(describeAction(ACTIONS.linkOpened, 'example.com')).toBe('opened a link (example.com)')
  })

  it('shows an action it does not know as it is', () => {
    expect(describeAction('radio.tuned', '')).toBe('radio.tuned')
  })
})
