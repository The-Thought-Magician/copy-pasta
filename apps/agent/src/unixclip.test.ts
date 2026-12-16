import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { run } from './run.ts'
import { createUnixClipboard } from './unixclip.ts'

const WAYLAND = { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0', XDG_RUNTIME_DIR: '/run/user/1' }
const X11 = { DISPLAY: ':0', HOME: '/home/me' }
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })

function setup(kind: 'linux' | 'darwin', env: NodeJS.ProcessEnv) {
  const fake = new FakeRun()
  return { fake, clipboard: createUnixClipboard(fake.run, kind, env) }
}

describe('clipboard on Wayland', () => {
  it('writes through wl-copy with the text on stdin only', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    await clipboard.set('hello $(rm -rf /)', false)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.file).toBe('wl-copy')
    expect(fake.calls[0]?.args).toEqual(['--type', 'text/plain;charset=utf-8'])
    expect(fake.calls[0]?.options.input).toBe('hello $(rm -rf /)')
    expect(fake.calls[0]?.options.env).toBe(WAYLAND)
  })

  it('does not wait for the process that holds the selection', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    await clipboard.set('x', false)
    expect(fake.calls[0]?.options.quiet).toBe(true)
  })

  it('clears the clipboard for empty text', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    await clipboard.set('', false)
    expect(fake.calls[0]?.args).toEqual(['--clear'])
    expect(fake.calls[0]?.options.input).toBeUndefined()
  })

  it('asks wl-copy for sensitive handling only when this version lists it', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    fake.results.push({ code: 0, stdout: 'Usage: wl-copy\n  --sensitive  hint\n', stderr: '' })
    await clipboard.set('pw', true)
    expect(fake.calls.map((call) => call.args)).toEqual([
      ['--help'],
      ['--sensitive', '--type', 'text/plain;charset=utf-8'],
    ])
  })

  it('writes a password normally when this version has no sensitive option', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    fake.results.push({ code: 0, stdout: '', stderr: 'Usage: wl-copy [options]\n' })
    await clipboard.set('pw', true)
    expect(fake.calls[1]?.args).toEqual(['--type', 'text/plain;charset=utf-8'])
  })

  it('writes a password normally when the help cannot be read', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await clipboard.set('pw', true)
    expect(fake.calls[1]?.args).toEqual(['--type', 'text/plain;charset=utf-8'])
  })

  it('sends a password once wl-copy is installed, without a restart', async () => {
    let installed = false
    const clipboard = createUnixClipboard(
      async () => {
        if (!installed) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
        return ok()
      },
      'linux',
      WAYLAND,
    )
    await expect(clipboard.set('pw', true)).rejects.toThrow('missing')
    installed = true
    await expect(clipboard.set('pw', true)).resolves.toBeUndefined()
  })

  it('does not look at the help for ordinary text', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    await clipboard.set('plain', false)
    expect(fake.calls).toHaveLength(1)
  })

  it('reads through wl-paste without a trailing newline', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    fake.results.push(ok('héllo\n'))
    expect(await clipboard.get()).toEqual({ text: 'héllo\n', secret: false })
    expect(fake.calls[0]?.file).toBe('wl-paste')
    expect(fake.calls[0]?.args).toEqual(['--no-newline', '--type', 'text'])
    expect(fake.calls[0]?.options.env).toBe(WAYLAND)
  })

  it.each([
    'No selection',
    'Nothing is copied',
    'No suitable type of content copied\nUse -l or --list-types to see a list of types currently offered.',
  ])('reads empty text when wl-paste says %j', async (stderr) => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    fake.results.push({ code: 1, stdout: '', stderr })
    expect(await clipboard.get()).toEqual({ text: '', secret: false })
  })

  it('fails when wl-paste fails for another reason', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    fake.results.push({ code: 1, stdout: '', stderr: 'Failed to connect to a Wayland server' })
    await expect(clipboard.get()).rejects.toThrow('clipboard read failed')
  })

  it('fails when wl-copy fails', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(clipboard.set('x', false)).rejects.toThrow('clipboard write failed')
  })

  it('lets a missing tool surface its own error code', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    fake.results.push(Object.assign(new Error('spawn wl-paste ENOENT'), { code: 'ENOENT' }))
    await expect(clipboard.get()).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('clipboard on X11', () => {
  it('writes through xclip with the text on stdin only', async () => {
    const { fake, clipboard } = setup('linux', X11)
    await clipboard.set('a "b" `c` \u{1f600}', true)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.file).toBe('xclip')
    expect(fake.calls[0]?.args).toEqual(['-selection', 'clipboard', '-in'])
    expect(fake.calls[0]?.options.input).toBe('a "b" `c` \u{1f600}')
    expect(fake.calls[0]?.options.quiet).toBe(true)
    expect(fake.calls[0]?.options.env).toBe(X11)
  })

  it('writes empty text the same way', async () => {
    const { fake, clipboard } = setup('linux', X11)
    await clipboard.set('', false)
    expect(fake.calls[0]?.args).toEqual(['-selection', 'clipboard', '-in'])
    expect(fake.calls[0]?.options.input).toBe('')
  })

  it('reads through xclip', async () => {
    const { fake, clipboard } = setup('linux', X11)
    fake.results.push(ok('text'))
    expect(await clipboard.get()).toEqual({ text: 'text', secret: false })
    expect(fake.calls[0]?.args).toEqual(['-selection', 'clipboard', '-out'])
  })

  it('reads empty text when the clipboard has no text', async () => {
    const { fake, clipboard } = setup('linux', X11)
    fake.results.push({ code: 1, stdout: '', stderr: 'Error: target STRING not available\n' })
    expect(await clipboard.get()).toEqual({ text: '', secret: false })
  })

  it('fails when xclip cannot open the display', async () => {
    const { fake, clipboard } = setup('linux', X11)
    fake.results.push({ code: 1, stdout: '', stderr: "Error: Can't open display: :0\n" })
    await expect(clipboard.get()).rejects.toThrow('clipboard read failed')
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(clipboard.set('x', false)).rejects.toThrow('clipboard write failed')
  })
})

describe('clipboard without a display', () => {
  it('fails with a code before running anything', async () => {
    const { fake, clipboard } = setup('linux', { HOME: '/home/me' })
    await expect(clipboard.get()).rejects.toMatchObject({ code: 'NO_DISPLAY' })
    await expect(clipboard.set('x', false)).rejects.toMatchObject({ code: 'NO_DISPLAY' })
    expect(fake.calls).toEqual([])
  })

  it('treats empty variables as unset', async () => {
    const { clipboard } = setup('linux', { WAYLAND_DISPLAY: '', DISPLAY: '' })
    await expect(clipboard.get()).rejects.toMatchObject({ code: 'NO_DISPLAY' })
  })
})

describe('clipboard on macOS', () => {
  const mac = { HOME: '/Users/me', LANG: 'C' }

  it('writes through pbcopy in a UTF-8 locale', async () => {
    const { fake, clipboard } = setup('darwin', mac)
    await clipboard.set('café', true)
    expect(fake.calls[0]?.file).toBe('pbcopy')
    expect(fake.calls[0]?.args).toEqual([])
    expect(fake.calls[0]?.options.input).toBe('café')
    expect(fake.calls[0]?.options.env).toEqual({
      HOME: '/Users/me',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
    })
    expect(fake.calls[0]?.options.quiet).toBeUndefined()
  })

  it('clears with an empty write', async () => {
    const { fake, clipboard } = setup('darwin', mac)
    await clipboard.set('', false)
    expect(fake.calls[0]?.options.input).toBe('')
  })

  it('reads through pbpaste', async () => {
    const { fake, clipboard } = setup('darwin', mac)
    fake.results.push(ok('日本語'))
    expect(await clipboard.get()).toEqual({ text: '日本語', secret: false })
    expect(fake.calls[0]?.file).toBe('pbpaste')
    expect(fake.calls[0]?.options.env).toMatchObject({ LC_ALL: 'en_US.UTF-8' })
  })

  it('fails when a tool fails', async () => {
    const { fake, clipboard } = setup('darwin', mac)
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(clipboard.get()).rejects.toThrow('clipboard read failed')
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(clipboard.set('x', false)).rejects.toThrow('clipboard write failed')
  })
})

describe('clipboard history', () => {
  it('is unsupported and never runs anything', async () => {
    const { fake, clipboard } = setup('linux', WAYLAND)
    expect(await clipboard.history()).toEqual({ state: 'unsupported', items: [] })
    expect(await clipboard.historyItem('{0A1B2C3D-4E5F-6789-ABCD-EF0123456789}')).toEqual({
      status: 'gone',
    })
    expect(fake.calls).toEqual([])
  })
})

describe('with a tool that leaves a background holder', () => {
  it('returns at once and gets the text on stdin', async () => {
    const dir = await scratchDir()
    const fake = join(dir, 'wl-copy')
    await writeFile(fake, '#!/bin/sh\ncat > "$OUT"\nsleep 60 &\necho $! > "$PIDFILE"\nexit 0\n')
    await chmod(fake, 0o755)
    const env = {
      PATH: `${dir}:/usr/bin:/bin`,
      WAYLAND_DISPLAY: 'wayland-test',
      OUT: join(dir, 'out'),
      PIDFILE: join(dir, 'pid'),
    }
    const text = 'a $(touch gone) "b" \u{1f600}'
    try {
      await createUnixClipboard(run, 'linux', env).set(text, false)
      expect(await readFile(join(dir, 'out'), 'utf8')).toBe(text)
    } finally {
      const pid = Number(await readFile(join(dir, 'pid'), 'utf8').catch(() => '0'))
      if (pid > 0) process.kill(pid)
    }
  })
})
