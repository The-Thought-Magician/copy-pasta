import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { POWERSHELL } from './clipboard.ts'
import { createPower } from './power.ts'

function setup() {
  const fake = new FakeRun()
  const order: string[] = []
  const wait = async (ms: number) => {
    order.push(`wait ${ms}`)
  }
  const run: typeof fake.run = async (file, args, options) => {
    order.push('run')
    return fake.run(file, args, options)
  }
  return { fake, order, power: createPower({ run, wait }) }
}

const SYSTEM32 = '/mnt/c/Windows/System32'

describe('power actions', () => {
  it.each([
    ['shutdown', `${SYSTEM32}/shutdown.exe`, ['/s', '/t', '5']],
    ['restart', `${SYSTEM32}/shutdown.exe`, ['/r', '/t', '5']],
    ['hibernate', `${SYSTEM32}/shutdown.exe`, ['/h']],
    ['lock', `${SYSTEM32}/rundll32.exe`, ['user32.dll,LockWorkStation']],
  ])('%s runs exactly one fixed command', async (action, file, args) => {
    const { fake, power } = setup()
    await power.perform(action)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.file).toBe(file)
    expect(fake.calls[0]?.args).toEqual(args)
    expect(fake.calls[0]?.options.cwd).toBe('/mnt/c')
    expect(fake.calls[0]?.options.input).toBeUndefined()
  })

  it('sleep script exits 1 on any failing line and 0 on success', async () => {
    const { fake, power } = setup()
    await power.perform('sleep')
    expect(fake.calls[0]?.options.input).toMatch(/^try \{ [^\n]* \} catch \{ exit 1 \}; exit 0\n$/)
  })

  it('sleep turns the monitor off through a PowerShell script on stdin', async () => {
    const { fake, power } = setup()
    await power.perform('sleep')
    const call = fake.calls[0]
    expect(call?.file).toBe(POWERSHELL)
    expect(call?.args).toEqual(['-NoProfile', '-NonInteractive', '-Command', '-'])
    expect(call?.options.input).toContain('SendMessage')
    expect(call?.options.input).toContain('0xF170')
    expect(call?.options.input).toContain('[IntPtr]2')
    expect(call?.options.cwd).toBe('/mnt/c')
  })

  it('waits for the reply to flush before running the command', async () => {
    const { order, power } = setup()
    await power.perform('lock')
    expect(order).toEqual(['wait 500', 'run'])
  })

  it.each(['format', '__proto__', 'constructor', '', 'SHUTDOWN'])(
    'refuses the name %j without running anything',
    async (name) => {
      const { fake, order, power } = setup()
      await expect(power.perform(name)).rejects.toThrow('unknown power action')
      expect(fake.calls).toEqual([])
      expect(order).toEqual([])
    },
  )

  it('fails when the command exits with an error', async () => {
    const { fake, power } = setup()
    fake.results.push({ code: 5, stdout: '', stderr: '' })
    await expect(power.perform('restart')).rejects.toThrow('power restart failed')
  })

  it('passes a start failure through', async () => {
    const { fake, power } = setup()
    fake.results.push(new Error('ENOENT'))
    await expect(power.perform('lock')).rejects.toThrow('ENOENT')
  })
})
