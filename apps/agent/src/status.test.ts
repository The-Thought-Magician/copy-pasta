import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { POWERSHELL } from './clipboard.ts'
import { createUnixStatus, createWindowsStatus } from './status.ts'

const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' })

describe('Windows status', () => {
  it('reads the battery and the Windows uptime in one guarded PowerShell call', async () => {
    const fake = new FakeRun()
    fake.results.push(ok('172800\r\n87 6\r\n'))
    const status = await createWindowsStatus(fake.run).read()
    expect(status).toEqual({ uptime: 172800, battery: { percent: 87, charging: true } })
    expect(fake.calls).toHaveLength(1)
    const [call] = fake.calls
    expect(call?.file).toBe(POWERSHELL)
    expect(call?.args).toEqual(['-NoProfile', '-NonInteractive', '-Command', '-'])
    expect(call?.options.cwd).toBe('/mnt/c')
    expect(call?.options.timeoutMs).toBeLessThanOrEqual(15_000)
    const script = call?.options.input ?? ''
    expect(script).toMatch(/^try \{ [^\n]* \} catch \{ exit 1 \}; exit 0\n$/)
    expect(script).toContain('Win32_OperatingSystem')
    expect(script).toContain('LastBootUpTime')
    expect(script).toContain('Win32_Battery')
  })

  it.each([
    [1, false],
    [2, true],
    [3, false],
    [4, false],
    [5, false],
    [6, true],
    [7, true],
    [8, true],
    [9, true],
    [10, false],
    [11, true],
  ])('maps BatteryStatus %i to charging %s', async (code, charging) => {
    const fake = new FakeRun()
    fake.results.push(ok(`60\n50 ${code}\n`))
    expect((await createWindowsStatus(fake.run).read()).battery).toEqual({ percent: 50, charging })
  })

  it('does not call a full battery charging', async () => {
    const fake = new FakeRun()
    fake.results.push(ok('60\n100 2\n'))
    expect((await createWindowsStatus(fake.run).read()).battery).toEqual({
      percent: 100,
      charging: false,
    })
  })

  it('shows only the uptime on a desktop with no battery', async () => {
    const fake = new FakeRun()
    fake.results.push(ok('60\nnone\n'))
    expect(await createWindowsStatus(fake.run).read()).toEqual({ uptime: 60, battery: null })
  })

  it('treats a battery line it cannot read as no battery', async () => {
    const fake = new FakeRun()
    fake.results.push(ok('60\n 6\n'))
    expect(await createWindowsStatus(fake.run).read()).toEqual({ uptime: 60, battery: null })
    fake.results.push(ok('60\n101 6\n'))
    expect(await createWindowsStatus(fake.run).read()).toEqual({ uptime: 60, battery: null })
  })

  it.each([
    ['a failing script', { code: 1, stdout: '60\nnone\n', stderr: '' }],
    ['no output', ok('')],
    ['an uptime that is not a number', ok('soon\nnone\n')],
  ])('fails on %s', async (_name, result) => {
    const fake = new FakeRun()
    fake.results.push(result)
    await expect(createWindowsStatus(fake.run).read()).rejects.toThrow('status')
  })
})

async function fakeRoot(): Promise<string> {
  const root = await scratchDir()
  await mkdir(join(root, 'proc'), { recursive: true })
  await mkdir(join(root, 'sys/class/power_supply'), { recursive: true })
  return root
}

async function battery(root: string, name: string, capacity: string, status: string) {
  const dir = join(root, 'sys/class/power_supply', name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'capacity'), `${capacity}\n`)
  await writeFile(join(dir, 'status'), `${status}\n`)
}

describe('Linux status', () => {
  const make = (root: string) =>
    createUnixStatus('linux', { run: new FakeRun().run, root, now: () => 0 })

  it('reads /proc/uptime and the first battery', async () => {
    const root = await fakeRoot()
    await writeFile(join(root, 'proc/uptime'), '3600.52 7000.10\n')
    await battery(root, 'BAT1', '34', 'Charging')
    await battery(root, 'BAT0', '80', 'Discharging')
    expect(await make(root).read()).toEqual({
      uptime: 3600,
      battery: { percent: 80, charging: false },
    })
  })

  it.each([
    ['Charging', true],
    ['Discharging', false],
    ['Full', false],
    ['Not charging', false],
    ['Unknown', false],
  ])('maps status %s to charging %s', async (text, charging) => {
    const root = await fakeRoot()
    await writeFile(join(root, 'proc/uptime'), '10.00 20.00\n')
    await battery(root, 'BAT0', '50', text)
    expect((await make(root).read()).battery).toEqual({ percent: 50, charging })
  })

  it('shows only the uptime when there is no battery, only a power supply', async () => {
    const root = await fakeRoot()
    await writeFile(join(root, 'proc/uptime'), '10.00 20.00\n')
    await battery(root, 'AC', '1', 'Unknown')
    expect(await make(root).read()).toEqual({ uptime: 10, battery: null })
  })

  it('shows only the uptime when there is no power supply folder', async () => {
    const root = await scratchDir()
    await mkdir(join(root, 'proc'), { recursive: true })
    await writeFile(join(root, 'proc/uptime'), '10.00 20.00\n')
    expect(await make(root).read()).toEqual({ uptime: 10, battery: null })
  })

  it.each([
    ['a capacity that is not a number', 'lots'],
    ['a capacity over 100', '101'],
  ])('ignores a battery with %s', async (_name, capacity) => {
    const root = await fakeRoot()
    await writeFile(join(root, 'proc/uptime'), '10.00 20.00\n')
    await battery(root, 'BAT0', capacity, 'Charging')
    expect((await make(root).read()).battery).toBeNull()
  })

  it('ignores a battery whose files cannot be read', async () => {
    const root = await fakeRoot()
    await writeFile(join(root, 'proc/uptime'), '10.00 20.00\n')
    await mkdir(join(root, 'sys/class/power_supply/BAT0'), { recursive: true })
    expect((await make(root).read()).battery).toBeNull()
  })

  it('fails when the uptime cannot be read', async () => {
    const root = await fakeRoot()
    await expect(make(root).read()).rejects.toThrow()
    await writeFile(join(root, 'proc/uptime'), 'garbage\n')
    await expect(make(root).read()).rejects.toThrow('status')
  })
})

describe('macOS status', () => {
  const NOW = 1_700_100_000_000
  const BOOT = '{ sec = 1700000000, usec = 123456 } Tue Nov 14 22:13:20 2023\n'
  const make = (fake: FakeRun) =>
    createUnixStatus('darwin', { run: fake.run, root: '/', now: () => NOW })

  it('reads pmset and kern.boottime', async () => {
    const fake = new FakeRun()
    fake.results.push(
      ok(
        "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1234)\t87%; discharging; 4:12 remaining present: true\n",
      ),
      ok(BOOT),
    )
    expect(await make(fake).read()).toEqual({
      uptime: 100_000,
      battery: { percent: 87, charging: false },
    })
    expect(fake.calls.map((call) => [call.file, call.args])).toEqual([
      ['pmset', ['-g', 'batt']],
      ['sysctl', ['-n', 'kern.boottime']],
    ])
  })

  it.each([
    ['87%; charging; 1:02 remaining present: true', true],
    ['99%; finishing charge; 0:05 remaining present: true', true],
    ['100%; charged; 0:00 remaining present: true', false],
    ['80%; AC attached; not charging present: true', false],
    ['80%; discharging; (no estimate) present: true', false],
  ])('reads %s', async (line, charging) => {
    const fake = new FakeRun()
    fake.results.push(
      ok(`Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t${line}\n`),
      ok(BOOT),
    )
    expect((await make(fake).read()).battery?.charging).toBe(charging)
  })

  it('shows only the uptime on a Mac with no battery', async () => {
    const fake = new FakeRun()
    fake.results.push(ok("Now drawing from 'AC Power'\n"), ok(BOOT))
    expect(await make(fake).read()).toEqual({ uptime: 100_000, battery: null })
  })

  it('shows only the uptime when pmset fails', async () => {
    const fake = new FakeRun()
    fake.results.push({ code: 1, stdout: '', stderr: 'no' }, ok(BOOT))
    expect((await make(fake).read()).battery).toBeNull()
  })

  it.each([
    ['sysctl failing', { code: 1, stdout: '', stderr: '' }],
    ['a boot time it cannot read', ok('nothing\n')],
  ])('fails on %s', async (_name, boot) => {
    const fake = new FakeRun()
    fake.results.push(ok(''), boot)
    await expect(make(fake).read()).rejects.toThrow('status')
  })

  it('never reports a negative uptime if the clock is behind the boot time', async () => {
    const fake = new FakeRun()
    fake.results.push(ok(''), ok('{ sec = 1800000000, usec = 0 }\n'))
    expect((await make(fake).read()).uptime).toBe(0)
  })
})
