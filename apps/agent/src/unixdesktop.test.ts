import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { createUnixDesktop, type UnixDesktopDeps } from './unixdesktop.ts'

const ALL = [
  'xdotool',
  'import',
  'grim',
  'ydotool',
  'xdg-open',
  'osascript',
  'screencapture',
  'sips',
  'open',
]
const SOCKET = '/run/user/1000/.ydotool_socket'

function build(
  os: 'linux' | 'darwin',
  env: NodeJS.ProcessEnv,
  { tools = ALL, files = [] as string[] } = {},
) {
  const fake = new FakeRun()
  const exists = (path: string) =>
    files.includes(path) || tools.some((tool) => path === `/usr/bin/${tool}`)
  const deps: UnixDesktopDeps = {
    os,
    run: fake.run,
    wait: async () => undefined,
    env: { PATH: '/usr/bin', ...env },
    home: '/home/me',
    uid: 1000,
    exists,
  }
  return { fake, unix: createUnixDesktop(deps), deps }
}
const without = (...gone: string[]) => ALL.filter((tool) => !gone.includes(tool))

describe('Linux with X11', () => {
  it('lists screen, input and open.path when the tools are there', () => {
    const { unix } = build('linux', { DISPLAY: ':0' })
    expect(unix.features()).toEqual(['screen', 'input', 'open.path'])
    expect(unix.notes()).toEqual([])
  })

  it.each([
    ['xdotool', ['xdotool']],
    ['import', ['import']],
    ['both', ['xdotool', 'import']],
  ])('lists no screen or input without %s', (_name, gone) => {
    const { unix } = build('linux', { DISPLAY: ':0' }, { tools: without(...gone) })
    expect(unix.features()).toEqual(['open.path'])
    expect(unix.notes()).toEqual([`screen and input are off: ${gone.join(', ')} not found`])
  })

  it('keeps X11 on a GNOME session', () => {
    const { unix } = build('linux', { DISPLAY: ':0', XDG_CURRENT_DESKTOP: 'GNOME' })
    expect(unix.features()).toContain('screen')
  })

  it('drives the desktop through the X11 tools, one job at a time', async () => {
    const { fake, unix } = build('linux', { DISPLAY: ':0' })
    fake.results.push(
      { code: 0, stdout: 'c2', stderr: '' },
      { code: 0, stdout: 'no', stderr: '' },
      { code: 0, stdout: 'bad', stderr: '' },
    )
    await expect(unix.desktop.capture()).rejects.toMatchObject({ code: 'failed' })
    expect(fake.calls.map((call) => call.file)).toEqual(['loginctl', 'loginctl', 'xdotool'])
    await unix.desktop.act({ t: 'input.keys', re: 'r', key: 'a', mods: [] }, undefined)
    expect(fake.calls.at(-1)).toMatchObject({ file: 'xdotool', args: ['key', '--', 'a'] })
  })
})

describe('Linux with Wayland', () => {
  const sway = { WAYLAND_DISPLAY: 'wayland-1', XDG_CURRENT_DESKTOP: 'sway' }

  it('lists screen and input with grim, ydotool and its socket', () => {
    const { unix } = build(
      'linux',
      { ...sway, XDG_RUNTIME_DIR: '/run/user/1000' },
      { files: [SOCKET] },
    )
    expect(unix.features()).toEqual(['screen', 'input', 'open.path'])
    expect(unix.notes()).toEqual([])
  })

  it.each([
    ['YDOTOOL_SOCKET', { YDOTOOL_SOCKET: '/x/sock' }, '/x/sock'],
    ['the runtime folder', { XDG_RUNTIME_DIR: '/run/user/1000' }, SOCKET],
    ['/tmp', {}, '/tmp/.ydotool_socket'],
  ])('finds the ydotool socket in %s and hands it on', async (_name, extra, socket) => {
    const { fake, unix } = build('linux', { ...sway, ...extra }, { files: [socket] })
    expect(unix.features()).toContain('input')
    await unix.desktop.act({ t: 'input.text', re: 'r', text: 'x' }, undefined)
    expect(fake.calls.at(-1)?.options.env?.YDOTOOL_SOCKET).toBe(socket)
  })

  it('lists screen only when ydotool or its daemon is missing', () => {
    const noDaemon = build('linux', sway)
    expect(noDaemon.unix.features()).toEqual(['screen', 'open.path'])
    expect(noDaemon.unix.notes()).toEqual([
      'input is off: ydotool is missing or its daemon (ydotoold) is not running',
    ])
    const noTool = build('linux', sway, {
      tools: without('ydotool'),
      files: ['/tmp/.ydotool_socket'],
    })
    expect(noTool.unix.features()).toEqual(['screen', 'open.path'])
  })

  it('tries a compositor that does not name itself', () => {
    const { unix } = build('linux', { WAYLAND_DISPLAY: 'wayland-1' })
    expect(unix.features()).toEqual(['screen', 'open.path'])
  })

  it('lists nothing without grim', () => {
    const { unix } = build('linux', sway, {
      tools: without('grim'),
      files: ['/tmp/.ydotool_socket'],
    })
    expect(unix.features()).toEqual(['open.path'])
    expect(unix.notes()).toEqual(['screen and input are off: grim not found'])
  })

  it.each(['GNOME', 'ubuntu:GNOME', 'KDE', 'Plasma'])('gives the reason on %s', (desktop) => {
    const { unix } = build('linux', { WAYLAND_DISPLAY: 'wayland-0', XDG_CURRENT_DESKTOP: desktop })
    expect(unix.features()).toEqual(['open.path'])
    expect(unix.notes()[0]).toMatch(/GNOME and KDE on Wayland block them/)
  })
})

describe('Linux without a desktop session', () => {
  it('lists nothing and says why', () => {
    const { unix } = build('linux', {})
    expect(unix.features()).toEqual([])
    expect(unix.notes()[0]).toMatch(/no graphical session/)
  })

  it('is refused when a request still comes', async () => {
    const { unix } = build('linux', {})
    await expect(unix.desktop.capture()).rejects.toMatchObject({ code: 'no_desktop' })
    await expect(
      unix.desktop.act({ t: 'input.keys', re: 'r', key: 'a', mods: [] }, undefined),
    ).rejects.toMatchObject({ code: 'no_desktop' })
  })

  it('lists open.path only with xdg-open', () => {
    const { unix } = build('linux', { DISPLAY: ':0' }, { tools: without('xdg-open') })
    expect(unix.features()).toEqual(['screen', 'input'])
  })
})

describe('macOS', () => {
  it('lists the three features when the tools are there', () => {
    const { unix } = build('darwin', {})
    expect(unix.features()).toEqual(['screen', 'input', 'open.path'])
    expect(unix.notes()).toEqual([])
  })

  it('lists nothing for the desktop without the tools, and open.path without open', () => {
    const { unix } = build('darwin', {}, { tools: without('screencapture', 'sips', 'open') })
    expect(unix.features()).toEqual([])
    expect(unix.notes()).toEqual(['screen and input are off: screencapture, sips not found'])
  })
})

describe('refresh', () => {
  it('looks at the tools again', async () => {
    const present = new Set(['/usr/bin/xdg-open'])
    const fake = new FakeRun()
    const unix = createUnixDesktop({
      os: 'linux',
      run: fake.run,
      wait: async () => undefined,
      env: { PATH: '/usr/bin', DISPLAY: ':0' },
      home: '/home/me',
      uid: 1000,
      exists: (path) => present.has(path),
    })
    expect(unix.features()).toEqual(['open.path'])
    present.add('/usr/bin/xdotool').add('/usr/bin/import')
    await unix.refresh()
    expect(unix.features()).toEqual(['screen', 'input', 'open.path'])
    present.delete('/usr/bin/xdotool')
    await unix.refresh()
    expect(unix.features()).toEqual(['open.path'])
  })
})
