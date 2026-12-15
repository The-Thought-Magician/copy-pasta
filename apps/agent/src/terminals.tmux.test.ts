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

async function manager() {
  const socket = `cptest-${randomId().slice(0, 8)}`
  sockets.push(socket)
  const home = await scratchDir()
  const make = () =>
    createTerminals({
      run,
      spawnPty: spawn,
      timers: realTimers,
      newId: randomId,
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
