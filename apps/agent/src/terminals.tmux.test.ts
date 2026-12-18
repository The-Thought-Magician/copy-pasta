import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { randomId } from '@copy-pasta/protocol'
import { spawn } from 'node-pty'
import { afterEach, describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { run } from './run.ts'
import { createTerminals, type TermSink } from './terminals.ts'
import { realTimers } from './timers.ts'

const conf = fileURLToPath(new URL('../tmux.conf', import.meta.url))
const sockets: string[] = []

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    await run('tmux', ['-L', socket, 'kill-server'])
    await rm(`/tmp/tmux-${process.getuid?.()}/${socket}`, { force: true })
  }
})

async function manager(newId: () => string = randomId) {
  const socket = `cptest-${randomId().slice(0, 8)}`
  sockets.push(socket)
  const home = await scratchDir()
  const make = () =>
    createTerminals({
      run,
      spawnPty: spawn,
      timers: realTimers,
      newId,
      log: () => undefined,
      onChange: () => undefined,
      confPath: conf,
      home,
      env: { ...process.env, LANG: 'C.UTF-8' },
      socket,
      commands: {
        zsh: { argv: ['/bin/sh'], cwd: home },
        powershell: { argv: ['/bin/sh'], cwd: home },
      },
    })
  return { socket, make }
}

function watcher() {
  let seen = ''
  const waiting: { needle: string; resolve: () => void }[] = []
  const sink: TermSink = {
    async output(_id, data) {
      seen += data
      for (const wait of waiting.filter((w) => seen.includes(w.needle))) wait.resolve()
    },
    closed: () => undefined,
  }
  return {
    sink,
    text: () => seen,
    until(needle: string): Promise<void> {
      if (seen.includes(needle)) return Promise.resolve()
      return new Promise((resolve, reject) => {
        waiting.push({ needle, resolve })
        setTimeout(() => reject(new Error(`timed out waiting for ${needle}`)), 8000)
      })
    },
  }
}

describe('terminals with a real tmux and pty', () => {
  it('runs a shell, survives a detach and a restart of the manager, and redraws on attach', async () => {
    const { socket, make } = await manager()
    const first = make()
    const out = watcher()
    const { id, attachment } = await first.open('zsh', 100, 30, out.sink)
    expect(first.list()).toEqual([{ id, shell: 'zsh' }])

    attachment.write('echo cp-$((20+22))\r')
    await out.until('cp-42')
    attachment.detach()

    const second = make()
    expect(second.list()).toEqual([])
    await second.load()
    expect(second.list()).toEqual([{ id, shell: 'zsh' }])

    const again = watcher()
    const reattached = await second.attach(id, 100, 30, again.sink)
    await again.until('cp-42')
    reattached.resize(80, 24)
    reattached.detach()

    const status = await run('tmux', ['-L', socket, 'show-options', '-gv', 'status'])
    expect(status.stdout.trim()).toBe('off')

    await second.kill(id)
    expect(second.list()).toEqual([])
    const listed = await run('tmux', ['-L', socket, 'list-sessions'])
    expect(listed.code).not.toBe(0)
  })

  it('keeps who opened a terminal in tmux, through a restart of the manager', async () => {
    const { make } = await manager()
    const first = make()
    const { attachment, id } = await first.open('zsh', 80, 24, watcher().sink, 'dev-1')
    const { attachment: plain, id: older } = await first.open('zsh', 80, 24, watcher().sink)
    expect(first.owners()).toEqual([
      { id, owner: 'dev-1' },
      { id: older, owner: undefined },
    ])
    const second = make()
    await second.load()
    expect(second.owners()).toHaveLength(2)
    expect(second.owners()).toContainEqual({ id, owner: 'dev-1' })
    expect(second.owners()).toContainEqual({ id: older, owner: undefined })
    attachment.detach()
    plain.detach()
    await second.kill(id)
    await second.kill(older)
  })

  it('reports a terminal gone when its shell exits', async () => {
    const { make } = await manager()
    const terminals = make()
    const closed = new Promise<boolean>((resolve) => {
      terminals
        .open('powershell', 80, 24, {
          output: async () => undefined,
          closed: (_id, gone) => resolve(gone),
        })
        .then(({ attachment }) => attachment.write('exit\r'))
    })
    expect(await closed).toBe(true)
    expect(terminals.list()).toEqual([])
  })
})

describe('exact session names with a real tmux', () => {
  const FIRST = `-${'A'.repeat(21)}`
  const SECOND = `-${'A'.repeat(20)}B`

  it('keeps tmux from matching by prefix, even when the name starts with a dash', async () => {
    const { socket } = await manager()
    const tmux = (...args: string[]) => run('tmux', ['-L', socket, ...args])
    for (const name of ['-abc', '-abcd', 'abc']) {
      expect((await tmux('new-session', '-d', '-s', name, '/bin/sh')).code).toBe(0)
    }
    expect((await tmux('set-option', '-t', '=-abc:', '@mark', 'x')).code).toBe(0)
    const marks = await tmux('list-sessions', '-F', '#{session_name}=#{@mark}')
    expect(marks.stdout.trim().split('\n').sort()).toEqual(['-abc=x', '-abcd=', 'abc='])
    expect((await tmux('kill-session', '-t', '=-ab')).code).not.toBe(0)
    expect((await tmux('kill-session', '-t', '=-abc')).code).toBe(0)
    const left = await tmux('list-sessions', '-F', '#{session_name}')
    expect(left.stdout.trim().split('\n').sort()).toEqual(['-abcd', 'abc'])
  })

  it('opens, attaches to and kills terminals whose ids start with a dash', async () => {
    const ids = [FIRST, SECOND]
    const { socket, make } = await manager(() => ids.shift() ?? randomId())
    const terminals = make()
    const one = watcher()
    const two = watcher()
    const a = await terminals.open('zsh', 80, 24, one.sink)
    const b = await terminals.open('zsh', 80, 24, two.sink)
    expect([a.id, b.id]).toEqual([FIRST, SECOND])
    a.attachment.write('echo one-$((1+1))\r')
    await one.until('one-2')
    b.attachment.write('echo two-$((2+1))\r')
    await two.until('two-3')
    expect(one.text()).not.toContain('two-3')
    a.attachment.detach()
    const again = watcher()
    const reattached = await terminals.attach(FIRST, 80, 24, again.sink)
    await again.until('one-2')
    reattached.detach()
    await terminals.kill(FIRST)
    const left = await run('tmux', ['-L', socket, 'list-sessions', '-F', '#{session_name}'])
    expect(left.stdout.trim()).toBe(SECOND)
    expect(terminals.list()).toEqual([{ id: SECOND, shell: 'zsh' }])
    b.attachment.detach()
  })
})

// A terminal 40 columns wide and 10 rows high, so a line of 100 characters takes three rows.
// The shell builds each line, so the typed command is not on screen as the same text.
const rep = (character: string, count: number) => `$(printf '${character}%.0s' $(seq ${count}))`

describe('reading text with a real tmux', () => {
  async function screen() {
    const { socket, make } = await manager()
    const terminals = make()
    const out = watcher()
    const { id, attachment } = await terminals.open('zsh', 40, 10, out.sink)
    await out.until('$ ')
    let n = 0
    const print = async (command: string) => {
      n += 1
      attachment.write(`${command}; echo fin-$((40+${n}))\r`)
      await out.until(`fin-${40 + n}`)
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    const tmux = (...args: string[]) => run('tmux', ['-L', socket, ...args])
    const rows = async (...flags: string[]) =>
      (await tmux('capture-pane', '-p', ...flags, '-t', `=${id}:`)).stdout.split('\n')
    return { terminals, id, print, rows, tmux }
  }

  it('reads wrapped lines whole, without the trailing blank rows', async () => {
    const s = await screen()
    await s.print(`echo ${rep('w', 100)}`)
    const text = await s.terminals.read(s.id)
    const lines = text.split('\n')
    expect(lines).toContain('w'.repeat(100))
    expect(lines.at(-1)).toMatch(/\$$/)
    expect(text.endsWith('\n')).toBe(false)
  })

  it('keeps at most 500 lines, the newest', async () => {
    const s = await screen()
    await s.print('seq 1 900')
    const lines = (await s.terminals.read(s.id)).split('\n')
    expect(lines.length).toBeLessThanOrEqual(500)
    expect(lines).toContain('900')
    expect(lines).not.toContain('300')
  })

  it('answers any row of a wrapped line with the whole line', async () => {
    const s = await screen()
    const long = `${'a'.repeat(40)}${'b'.repeat(40)}${'c'.repeat(20)}`
    await s.print(`echo ${rep('a', 40)}${rep('b', 40)}${rep('c', 20)}`)
    const first = (await s.rows()).indexOf('a'.repeat(40))
    expect(first).toBeGreaterThanOrEqual(0)
    for (const row of [first, first + 1, first + 2]) {
      expect(await s.terminals.line(s.id, row)).toBe(long)
    }
    expect(await s.terminals.line(s.id, first + 3)).not.toBe(long)
  })

  it('does not take a line of exactly the width for a wrapped one', async () => {
    const s = await screen()
    const exact = 'e'.repeat(40)
    await s.print(`echo ${rep('e', 40)}; echo next-line`)
    const at = (await s.rows()).indexOf(exact)
    expect(at).toBeGreaterThanOrEqual(0)
    expect(await s.terminals.line(s.id, at)).toBe(exact)
    expect(await s.terminals.line(s.id, at + 1)).toBe('next-line')
  })

  it('keeps spaces where a line wraps', async () => {
    const s = await screen()
    const spaced = `${'x'.repeat(38)}    ${'y'.repeat(6)}`
    await s.print(`echo "${rep('x', 38)}    ${rep('y', 6)}"`)
    const first = (await s.rows()).findIndex((row) => row.startsWith('x'.repeat(38)))
    expect(first).toBeGreaterThanOrEqual(0)
    expect(await s.terminals.line(s.id, first + 1)).toBe(spaced)
  })

  it('maps wide characters, which do not always fill the last column', async () => {
    const s = await screen()
    const wide = '\u6f22'.repeat(30)
    await s.print(`echo ${rep('\u6f22', 30)}`)
    const first = (await s.rows()).findIndex((row) => row.startsWith('\u6f22'))
    expect(first).toBeGreaterThanOrEqual(0)
    expect(await s.terminals.line(s.id, first)).toBe(wide)
    expect(await s.terminals.line(s.id, first + 1)).toBe(wide)
  })

  it('counts rows from the top of a view scrolled back in copy mode', async () => {
    const s = await screen()
    const long = `${'p'.repeat(40)}${'q'.repeat(40)}${'r'.repeat(20)}`
    await s.print(`echo ${rep('p', 40)}${rep('q', 40)}${rep('r', 20)}; seq 1 8`)
    expect((await s.tmux('copy-mode', '-t', `=${s.id}:`)).code).toBe(0)
    await s.tmux('send-keys', '-t', `=${s.id}:`, '-X', '-N', '4', 'scroll-up')
    // tmux numbers the lines of history from the top, and says how far up the view is.
    const all = await s.rows('-S', '-')
    const state = await s.tmux(
      'display-message',
      '-p',
      '-t',
      `=${s.id}:`,
      '#{history_size} #{scroll_position}',
    )
    const [history = 0, up = 0] = state.stdout.trim().split(' ').map(Number)
    expect(up).toBe(4)
    const middle = all.indexOf('q'.repeat(40)) - history + up
    expect(middle).toBeGreaterThanOrEqual(0)
    expect(middle).toBeLessThan(10)
    expect(await s.terminals.line(s.id, middle)).toBe(long)
  })

  it('says a full-screen program is not supported', async () => {
    const s = await screen()
    await s.print('printf "\\033[?1049h"')
    await expect(s.terminals.line(s.id, 0)).rejects.toMatchObject({ code: 'unsupported' })
  })
})
