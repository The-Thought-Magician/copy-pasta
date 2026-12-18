import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { POWERSHELL } from './clipboard.ts'
import { buildSystem, detectOs, unixCommands, WSL_SYSTEM } from './system.ts'

const WINDOWS = [
  'status',
  'link',
  'screen',
  'input',
  'input.mods',
  'open.path',
  'screen.monitors',
  'screen.live',
]

describe('detectOs', () => {
  it.each([
    ['linux', '5.15.153.1-microsoft-standard-WSL2', 'wsl'],
    ['linux', '6.6.0-Microsoft', 'wsl'],
    ['linux', '4.4.0-19041-MICROSOFT', 'wsl'],
    ['linux', '6.8.0-45-generic', 'linux'],
    ['linux', '', 'linux'],
    ['darwin', '23.4.0', 'darwin'],
    ['darwin', '5.15.0-microsoft-standard', 'darwin'],
  ])('%s with kernel %j is %s', (platform, release, expected) => {
    expect(detectOs({ platform, release })).toBe(expected)
  })

  it.each(['win32', 'freebsd', 'sunos', 'aix'])('refuses %s with a clear message', (platform) => {
    expect(() => detectOs({ platform, release: '10.0' })).toThrow(
      `copy-pasta runs on Windows 11 with WSL2, Linux and macOS, not on ${platform}`,
    )
  })
})

describe('unixCommands', () => {
  const only =
    (...paths: string[]) =>
    (path: string) =>
      paths.includes(path)

  it.each([
    ['/usr/bin/zsh', '/usr/bin/zsh'],
    ['/bin/bash', '/bin/bash'],
    ['/opt/homebrew/bin/zsh', '/opt/homebrew/bin/zsh'],
  ])('uses $SHELL %s when it is zsh or bash and exists', (shell, expected) => {
    const commands = unixCommands('linux', { SHELL: shell }, '/home/me', only(shell))
    expect(commands.zsh).toEqual({ argv: [expected, '-l'], cwd: '/home/me' })
    expect(commands.powershell).toBeUndefined()
  })

  it.each([
    ['/usr/bin/fish'],
    ['/usr/bin/zsh-fake'],
    ['zsh'],
    ['/usr/bin/zsh/'],
    ['/gone/zsh'],
    [''],
    [undefined],
  ])('ignores $SHELL %j', (shell) => {
    const commands = unixCommands(
      'linux',
      { SHELL: shell },
      '/home/me',
      only('/usr/bin/fish', '/bin/bash', '/bin/zsh'),
    )
    expect(commands.zsh?.argv[0]).toBe('/bin/bash')
  })

  it('falls back to /bin/zsh on Linux when there is no /bin/bash', () => {
    expect(unixCommands('linux', {}, '/home/me', only('/bin/zsh')).zsh?.argv).toEqual([
      '/bin/zsh',
      '-l',
    ])
  })

  it('prefers /bin/zsh on macOS, where launchd gives no $SHELL and zsh is the default', () => {
    const commands = unixCommands('darwin', {}, '/Users/me', only('/bin/bash', '/bin/zsh'))
    expect(commands.zsh).toEqual({ argv: ['/bin/zsh', '-l'], cwd: '/Users/me' })
  })

  it('offers no shell when none exists', () => {
    expect(unixCommands('linux', { SHELL: '/bin/zsh' }, '/home/me', () => false)).toEqual({})
  })
})

describe('buildSystem', () => {
  function build(os: 'wsl' | 'linux' | 'darwin', env: NodeJS.ProcessEnv = {}, home = '/home/me') {
    const fake = new FakeRun()
    const system = buildSystem(os, {
      run: fake.run,
      wait: async () => undefined,
      env,
      home,
      uid: 1000,
      exists: () => true,
    })
    return { fake, system }
  }

  it('keeps the Windows parts on WSL', async () => {
    const { fake, system } = build('wsl', { WAYLAND_DISPLAY: 'wayland-0' })
    expect(system.info).toBe(WSL_SYSTEM)
    expect(WSL_SYSTEM).toEqual({
      os: 'wsl',
      power: ['shutdown', 'restart', 'sleep', 'hibernate', 'lock'],
      shells: ['zsh', 'powershell'],
    })
    expect(system.commands.zsh).toEqual({ argv: ['zsh', '-l'], cwd: '/home/me' })
    expect(system.commands.powershell).toEqual({ argv: [POWERSHELL, '-NoLogo'], cwd: '/mnt/c' })
    await system.clipboard.set('x', false)
    await system.power.perform('lock')
    expect(fake.calls.map((call) => call.file)).toEqual([
      POWERSHELL,
      '/mnt/c/Windows/System32/rundll32.exe',
    ])
  })

  it('uses the Unix parts on Linux', async () => {
    const home = await scratchDir()
    const { fake, system } = build('linux', { DISPLAY: ':0', SHELL: '/bin/bash' }, home)
    expect(system.info).toEqual({
      os: 'linux',
      power: ['shutdown', 'restart', 'sleep', 'hibernate', 'lock'],
      shells: ['zsh'],
    })
    expect(system.commands.zsh?.argv).toEqual(['/bin/bash', '-l'])
    expect(system.commands.powershell).toBeUndefined()
    await system.clipboard.set('x', false)
    await system.power.perform('sleep')
    fake.results.push({ code: 0, stdout: '', stderr: '' })
    expect(await system.downloads()).toBe(join(home, 'Downloads'))
    expect(fake.calls.map((call) => call.file)).toEqual(['xclip', 'systemctl', 'xdg-user-dir'])
  })

  it('uses the Unix parts on macOS and offers no hibernate', async () => {
    const { fake, system } = build('darwin')
    expect(system.info).toEqual({
      os: 'darwin',
      power: ['shutdown', 'restart', 'sleep', 'lock'],
      shells: ['zsh'],
    })
    await system.clipboard.get()
    await system.power.perform('sleep')
    expect(fake.calls.map((call) => call.file)).toEqual(['pbpaste', 'pmset'])
  })

  it('lists no shell when the system has none', () => {
    const system = buildSystem('linux', {
      run: new FakeRun().run,
      wait: async () => undefined,
      env: {},
      home: '/home/me',
      uid: 1000,
      exists: () => false,
    })
    expect(system.info.shells).toEqual([])
  })

  it('offers the desktop features on Linux and macOS only when their tools are on the PATH', () => {
    const present = new Set<string>()
    const make = (os: 'linux' | 'darwin', env: NodeJS.ProcessEnv) =>
      buildSystem(os, {
        run: new FakeRun().run,
        wait: async () => undefined,
        env: { PATH: '/usr/bin', ...env },
        home: '/home/me',
        uid: 1000,
        exists: (path) => present.has(path),
        tmp: '/scratch',
      }).laptop
    const linux = make('linux', { DISPLAY: ':0' })
    const mac = make('darwin', {})
    expect(linux.features).toEqual(['status', 'link'])
    expect(mac.features).toEqual(['status', 'link'])
    expect(linux.notes?.()).toEqual(['screen and input are off: xdotool, import not found'])
    expect(linux.desktop).toBeDefined()
    expect(linux.paths).toBeDefined()
    for (const tool of [
      'xdotool',
      'import',
      'xdg-open',
      'osascript',
      'screencapture',
      'sips',
      'open',
    ]) {
      present.add(`/usr/bin/${tool}`)
    }
    return Promise.all([linux.refresh?.(), mac.refresh?.()]).then(() => {
      expect(linux.features).toEqual(['status', 'link', 'screen', 'input', 'open.path'])
      expect(mac.features).toEqual(['status', 'link', 'screen', 'input', 'open.path'])
      expect(mac.notes?.()).toEqual([])
    })
  })

  it('also offers the screen, input and open.path on WSL, with the modules behind them', () => {
    const { laptop } = build('wsl').system
    expect(laptop.features).toEqual(WINDOWS)
    expect(laptop.desktop).toBeDefined()
    expect(laptop.desktop?.monitors).toBeDefined()
    expect(laptop.desktop?.watch).toBeDefined()
    expect(laptop.paths).toBeDefined()
    laptop.close?.()
  })

  it('has no worker to close on Linux and macOS', () => {
    expect(build('linux').system.laptop.close).toBeUndefined()
  })

  it('lists unlock on WSL only after the helper says a PIN is stored', async () => {
    const { fake, system } = build('wsl')
    const { laptop } = system
    fake.results.push({ code: 0, stdout: '{"ok":true,"pin":true}', stderr: '' })
    await laptop.refresh?.()
    expect(laptop.features).toEqual([...WINDOWS, 'unlock'])
    fake.results.push({ code: 0, stdout: '{"ok":false,"code":"unavailable"}', stderr: '' })
    await laptop.refresh?.()
    expect(laptop.features).toEqual(WINDOWS)
    fake.results.push({ code: 0, stdout: '{"ok":true,"unlocked":true}', stderr: '' })
    await laptop.unlock?.()
    expect(fake.calls.at(-1)?.file).toBe('/mnt/c/Program Files/copy-pasta/copypasta-helper.exe')
  })

  it('has no unlock on Linux and macOS', () => {
    const { laptop } = build('linux').system
    expect(laptop.unlock).toBeUndefined()
  })

  it('reads the status and opens links through Windows on WSL', async () => {
    const { fake, system } = build('wsl')
    fake.results.push({ code: 0, stdout: '60\nnone\n', stderr: '' })
    expect(await system.laptop.status.read()).toEqual({ uptime: 60, battery: null })
    await system.laptop.links.open('https://example.com/')
    expect(fake.calls.map((call) => call.file)).toEqual([
      POWERSHELL,
      '/mnt/c/Windows/System32/rundll32.exe',
    ])
  })

  it('opens links with xdg-open on Linux and open on macOS', async () => {
    const linux = build('linux')
    await linux.system.laptop.links.open('https://example.com/')
    expect(linux.fake.calls[0]?.file).toBe('xdg-open')
    const mac = build('darwin')
    await mac.system.laptop.links.open('https://example.com/')
    expect(mac.fake.calls[0]?.file).toBe('open')
  })

  it('reads the macOS status with pmset and sysctl', async () => {
    const mac = build('darwin')
    mac.fake.results.push(
      { code: 0, stdout: '', stderr: '' },
      { code: 0, stdout: '{ sec = 1700000000, usec = 0 }', stderr: '' },
    )
    expect((await mac.system.laptop.status.read()).battery).toBeNull()
    expect(mac.fake.calls.map((call) => call.file)).toEqual(['pmset', 'sysctl'])
  })
})
