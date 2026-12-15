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
