import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { createUnixPower } from './unixpower.ts'

function setup(os: 'linux' | 'darwin') {
  const fake = new FakeRun()
  const order: string[] = []
  const wait = async (ms: number) => {
    order.push(`wait ${ms}`)
  }
  const run: typeof fake.run = async (file, args, options) => {
    order.push('run')
    return fake.run(file, args, options)
  }
  return { fake, order, power: createUnixPower(os, { run, wait, uid: 1000 }) }
}

describe('Linux power', () => {
  it.each([
    ['shutdown', ['poweroff']],
    ['restart', ['reboot']],
    ['sleep', ['suspend']],
    ['hibernate', ['hibernate']],
  ])('%s runs one fixed systemctl command after the flush wait', async (action, args) => {
    const { fake, order, power } = setup('linux')
    await power.perform(action)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.file).toBe('systemctl')
    expect(fake.calls[0]?.args).toEqual(args)
    expect(fake.calls[0]?.options.input).toBeUndefined()
    expect(order).toEqual(['wait 500', 'run'])
  })

  it('locks the graphical session of the user, which a user service is not part of', async () => {
    const { fake, power } = setup('linux')
    fake.results.push({ code: 0, stdout: 'c2\n', stderr: '' })
    await power.perform('lock')
    expect(fake.calls.map((call) => [call.file, call.args])).toEqual([
      ['loginctl', ['show-user', '1000', '--property=Display', '--value']],
      ['loginctl', ['lock-session', 'c2']],
    ])
  })

  it.each([
    ['empty', ''],
    ['with a space', 'c2 x'],
    ['an option', '--help'],
  ])('does not lock when the session id is %s', async (_name, stdout) => {
    const { fake, power } = setup('linux')
    fake.results.push({ code: 0, stdout, stderr: '' })
    await expect(power.perform('lock')).rejects.toMatchObject({ code: 'NO_SESSION' })
    expect(fake.calls).toHaveLength(1)
  })

  it('does not lock when the lookup fails', async () => {
    const { fake, power } = setup('linux')
    fake.results.push({ code: 1, stdout: 'c2\n', stderr: '' })
    await expect(power.perform('lock')).rejects.toMatchObject({ code: 'NO_SESSION' })
  })

  it('fails when the command fails', async () => {
    const { fake, power } = setup('linux')
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(power.perform('sleep')).rejects.toThrow('power sleep failed')
    fake.results.push({ code: 0, stdout: 'c2', stderr: '' }, { code: 1, stdout: '', stderr: '' })
    await expect(power.perform('lock')).rejects.toThrow('power lock failed')
  })
})

describe('macOS power', () => {
  it.each([
    ['sleep', 'pmset', ['sleepnow']],
    ['lock', 'pmset', ['displaysleepnow']],
    ['shutdown', 'osascript', ['-e', 'tell application "System Events" to shut down']],
    ['restart', 'osascript', ['-e', 'tell application "System Events" to restart']],
  ])('%s runs one fixed command', async (action, file, args) => {
    const { fake, order, power } = setup('darwin')
    await power.perform(action)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.file).toBe(file)
    expect(fake.calls[0]?.args).toEqual(args)
    expect(order).toEqual(['wait 500', 'run'])
  })

  it('has no hibernate', async () => {
    const { fake, power } = setup('darwin')
    await expect(power.perform('hibernate')).rejects.toThrow('not available')
    expect(fake.calls).toEqual([])
  })

  it('fails when the command fails', async () => {
    const { fake, power } = setup('darwin')
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(power.perform('shutdown')).rejects.toThrow('power shutdown failed')
  })
})

describe('unknown actions', () => {
  it.each(['linux', 'darwin'] as const)('are refused on %s', async (os) => {
    const { fake, power } = setup(os)
    await expect(power.perform('reboot')).rejects.toThrow('unknown power action')
    await expect(power.perform('__proto__')).rejects.toThrow('unknown power action')
    expect(fake.calls).toEqual([])
  })
})
