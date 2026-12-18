import { randomId } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { FakeRun, FakeSpawn, FakeTimers } from '../test/fakes.ts'
import { makeLogger } from './log.ts'
import {
  createTerminals,
  MAX_TERMINALS,
  OUTPUT_BUDGET,
  splitOutput,
  type TermSink,
} from './terminals.ts'

const ID = 'AAAAAAAAAAAAAAAAAAAAAA'
const ID2 = 'BBBBBBBBBBBBBBBBBBBBBB'
const SOCKET = 'cptest'
const CONF = '/app/tmux.conf'
const tmux = (...rest: string[]) => ['-L', SOCKET, '-f', CONF, ...rest]
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })

function setup(
  options: {
    ids?: string[]
    env?: NodeJS.ProcessEnv
    commands?: NonNullable<Parameters<typeof createTerminals>[0]['commands']>
  } = {},
) {
  const fake = new FakeRun()
  const spawn = new FakeSpawn()
  const timers = new FakeTimers()
  const lines: string[] = []
  const ids = [...(options.ids ?? [ID, ID2])]
  let changes = 0
  const terminals = createTerminals({
    run: fake.run,
    spawnPty: spawn.spawn,
    timers,
    newId: () => ids.shift() ?? randomId(),
    log: makeLogger((line) => lines.push(line)),
    onChange: () => {
      changes += 1
    },
    confPath: CONF,
    home: '/home/me',
    env: options.env ?? { PATH: '/usr/bin', TMUX: '/tmp/tmux-1/default,1,0', GONE: undefined },
    socket: SOCKET,
    commands: options.commands ?? {
      zsh: { argv: ['zsh', '-l'], cwd: '/home/me' },
      powershell: { argv: ['/ps.exe', '-NoLogo'], cwd: '/mnt/c' },
    },
  })
  return { fake, spawn, timers, lines, terminals, changes: () => changes }
}

function sink() {
  const out: string[] = []
  const closed: boolean[] = []
  const ids: string[] = []
  let hold: Promise<void> = Promise.resolve()
  const value: TermSink = {
    output: (id, data) => {
      ids.push(id)
      out.push(data)
      return hold
    },
    closed: (id, gone) => {
      ids.push(id)
      closed.push(gone)
    },
  }
  return {
    out,
    ids,
    closed,
    value,
    block(promise: Promise<void>) {
      hold = promise
    },
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

describe('splitOutput', () => {
  const encoded = (text: string) => Buffer.byteLength(JSON.stringify(text)) - 2

  it('returns nothing for empty text', () => {
    expect(splitOutput('', 100)).toEqual([])
  })

  it('keeps short text in one piece', () => {
    expect(splitOutput('hello\r\n', 100)).toEqual(['hello\r\n'])
  })

  it('splits long text so each JSON-encoded piece fits the budget, and loses nothing', () => {
    const text = 'abc'.repeat(1000)
    const pieces = splitOutput(text, 100)
    expect(pieces.join('')).toBe(text)
    for (const piece of pieces) expect(encoded(piece)).toBeLessThanOrEqual(100)
  })

  it('measures control characters at their escaped size', () => {
    const text = '\u0001'.repeat(100)
    const pieces = splitOutput(text, 60)
    expect(pieces.join('')).toBe(text)
    expect(pieces.every((piece) => piece.length === 10)).toBe(true)
    for (const piece of pieces) expect(encoded(piece)).toBeLessThanOrEqual(60)
  })

  it.each([
    ['\b\t\n\f\r', 2],
    ['"\\', 2],
    ['a', 1],
    ['\u007f', 1],
    ['é', 2],
    ['€', 3],
    ['\u{1f600}', 4],
    ['\ud800', 6],
    ['\u0000', 6],
  ])('counts %j at its JSON size', (text) => {
    expect(encoded(text)).toBeGreaterThan(0)
    const one = [...text][0] ?? ''
    expect(
      splitOutput(one.repeat(50), encoded(one) * 10).every((p) => encoded(p) <= encoded(one) * 10),
    ).toBe(true)
    expect(splitOutput(one.repeat(50), encoded(one) * 10)).toHaveLength(5)
  })

  it('never splits a surrogate pair', () => {
    const text = '\u{1f600}'.repeat(50)
    for (const budget of [4, 5, 7, 9, 13]) {
      const pieces = splitOutput(text, budget)
      expect(pieces.join('')).toBe(text)
      for (const piece of pieces) expect(piece.isWellFormed()).toBe(true)
    }
  })

  it('always makes progress even when one character exceeds the budget', () => {
    expect(splitOutput('\u{1f600}\u{1f600}', 1)).toEqual(['\u{1f600}', '\u{1f600}'])
  })

  it('uses a budget far below the frame limit', () => {
    expect(OUTPUT_BUDGET).toBeLessThanOrEqual(64 * 1024)
  })
})

describe('load', () => {
  it('lists surviving sessions with their shell', async () => {
    const { fake, terminals } = setup()
    fake.results.push(ok(`${ID}\tzsh\n${ID2}\tpowershell\n`))
    await terminals.load()
    expect(terminals.list()).toEqual([
      { id: ID, shell: 'zsh' },
      { id: ID2, shell: 'powershell' },
    ])
    expect(fake.calls[0]?.file).toBe('tmux')
    expect(fake.calls[0]?.args).toEqual(
      tmux('list-sessions', '-F', '#{session_name}\t#{@cp_shell}\t#{@cp_owner}'),
    )
  })

  it('ignores sessions that are not ours', async () => {
    const { fake, terminals } = setup()
    fake.results.push(ok(`0\tzsh\n${ID}\t\n${ID2}\tbash\nnot-an-id\tzsh\n\n${ID}\tzsh\n`))
    await terminals.load()
    expect(terminals.list()).toEqual([{ id: ID, shell: 'zsh' }])
  })

  it.each([
    'no server running on /tmp/tmux-1000/copypasta',
    'error connecting to /tmp/tmux-1000/copypasta (No such file or directory)',
    'server exited unexpectedly',
  ])('treats %j as no sessions', async (stderr) => {
    const { fake, terminals } = setup()
    fake.results.push({ code: 1, stdout: '', stderr })
    await terminals.load()
    expect(terminals.list()).toEqual([])
  })

  it('fails on any other tmux error', async () => {
    const { fake, terminals } = setup()
    fake.results.push({ code: 1, stdout: '', stderr: 'unknown option' })
    await expect(terminals.load()).rejects.toThrow('tmux failed')
  })

  it('fails when tmux cannot be started', async () => {
    const { fake, terminals } = setup()
    fake.results.push(new Error('ENOENT'))
    await expect(terminals.load()).rejects.toThrow('ENOENT')
  })

  it('replaces the list on a second load', async () => {
    const { fake, terminals } = setup()
    fake.results.push(ok(`${ID}\tzsh\n`))
    await terminals.load()
    fake.results.push(ok(''))
    await terminals.load()
    expect(terminals.list()).toEqual([])
  })
})

describe('terminal owner', () => {
  it('records the device that opened a terminal in the tmux session', async () => {
    const { fake, terminals } = setup()
    await terminals.open('zsh', 100, 30, sink().value, 'dev-1')
    expect(fake.calls[0]?.args.slice(-12)).toEqual([
      ';',
      'set-option',
      '-t',
      `=${ID}:`,
      '@cp_shell',
      'zsh',
      ';',
      'set-option',
      '-t',
      `=${ID}:`,
      '@cp_owner',
      'dev-1',
    ])
    expect(terminals.owners()).toEqual([{ id: ID, owner: 'dev-1' }])
  })

  it('has no owner for a terminal opened without one', async () => {
    const { fake, terminals } = setup()
    await terminals.open('zsh', 100, 30, sink().value)
    expect(fake.calls[0]?.args).not.toContain('@cp_owner')
    expect(terminals.owners()).toEqual([{ id: ID, owner: undefined }])
  })

  it('reads the owner back after a restart, and none for an older terminal or a bad value', async () => {
    const { fake, terminals } = setup()
    fake.results.push(
      ok(`${ID}\tzsh\tdev-1\n${ID2}\tzsh\t\n${'C'.repeat(22)}\tzsh\ta b\n${'D'.repeat(22)}\tzsh\n`),
    )
    await terminals.load()
    expect(terminals.owners()).toEqual([
      { id: ID, owner: 'dev-1' },
      { id: ID2, owner: undefined },
      { id: 'C'.repeat(22), owner: undefined },
      { id: 'D'.repeat(22), owner: undefined },
    ])
  })

  it('forgets the owner of a terminal that is closed', async () => {
    const { fake, terminals } = setup()
    await terminals.open('zsh', 100, 30, sink().value, 'dev-1')
    await terminals.kill(ID)
    expect(terminals.owners()).toEqual([])
    await terminals.open('zsh', 100, 30, sink().value, 'dev-1')
    fake.results.push(ok(''))
    await terminals.load()
    expect(terminals.owners()).toEqual([])
  })

  it('forgets the owner of a terminal that tmux no longer lists', async () => {
    const { fake, spawn, terminals } = setup()
    await terminals.open('zsh', 100, 30, sink().value, 'dev-1')
    fake.results.push({ code: 1, stdout: '', stderr: 'no server running on /tmp/x' })
    spawn.spawned[0]?.pty.emitExit()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(terminals.owners()).toEqual([])
  })
})

describe('open', () => {
  it('creates a tmux session named by a random id and attaches', async () => {
    const { fake, spawn, terminals, changes } = setup()
    const s = sink()
    const { id } = await terminals.open('zsh', 100, 30, s.value)
    expect(id).toBe(ID)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.file).toBe('tmux')
    expect(fake.calls[0]?.args).toEqual(
      tmux(
        'new-session',
        '-d',
        '-s',
        ID,
        '-x',
        '100',
        '-y',
        '30',
        '-c',
        '/home/me',
        'zsh',
        '-l',
        ';',
        'set-option',
        '-t',
        `=${ID}:`,
        '@cp_shell',
        'zsh',
      ),
    )
    expect(fake.calls[0]?.options.env).not.toHaveProperty('TMUX')
    expect(terminals.list()).toEqual([{ id: ID, shell: 'zsh' }])
    expect(changes()).toBe(1)
    expect(spawn.spawned).toHaveLength(1)
  })

  it('starts PowerShell in the Windows drive', async () => {
    const { fake, terminals } = setup()
    await terminals.open('powershell', 80, 24, sink().value)
    const args = fake.calls[0]?.args ?? []
    expect(args.slice(args.indexOf('-c'), args.indexOf('-c') + 4)).toEqual([
      '-c',
      '/mnt/c',
      '/ps.exe',
      '-NoLogo',
    ])
  })

  it('attaches with node-pty using an exact session target and a clean environment', async () => {
    const { spawn, terminals } = setup()
    await terminals.open('zsh', 100, 30, sink().value)
    const call = spawn.spawned[0]
    expect(call?.file).toBe('tmux')
    expect(call?.args).toEqual(['-L', SOCKET, 'attach-session', '-t', `=${ID}`])
    expect(call?.options).toEqual({
      name: 'xterm-256color',
      cols: 100,
      rows: 30,
      cwd: '/home/me',
      env: { PATH: '/usr/bin', TERM: 'xterm-256color' },
    })
  })

  it('refuses a ninth terminal without running tmux', async () => {
    const { fake, terminals } = setup({ ids: Array.from({ length: 9 }, () => randomId()) })
    for (let i = 0; i < MAX_TERMINALS; i++) await terminals.open('zsh', 80, 24, sink().value)
    const before = fake.calls.length
    await expect(terminals.open('zsh', 80, 24, sink().value)).rejects.toMatchObject({
      code: 'too_many',
    })
    expect(fake.calls).toHaveLength(before)
  })

  it('counts terminals that are still being created', async () => {
    const { terminals } = setup({ ids: Array.from({ length: 12 }, () => randomId()) })
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => terminals.open('zsh', 80, 24, sink().value)),
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(MAX_TERMINALS)
    expect(terminals.list()).toHaveLength(MAX_TERMINALS)
  })

  it('leaves no trace when tmux fails, and frees the slot', async () => {
    const { fake, terminals, changes } = setup()
    fake.results.push({ code: 1, stdout: '', stderr: 'boom' })
    await expect(terminals.open('zsh', 80, 24, sink().value)).rejects.toMatchObject({
      code: 'failed',
    })
    expect(terminals.list()).toEqual([])
    expect(changes()).toBe(0)
    await expect(terminals.open('zsh', 80, 24, sink().value)).resolves.toMatchObject({ id: ID2 })
  })

  it('frees the slot when tmux cannot be started', async () => {
    const { fake, terminals } = setup()
    fake.results.push(new Error('ENOENT'))
    await expect(terminals.open('zsh', 80, 24, sink().value)).rejects.toThrow('ENOENT')
    expect(terminals.list()).toEqual([])
  })
})

describe('a system without PowerShell', () => {
  const commands = { zsh: { argv: ['/bin/bash', '-l'], cwd: '/home/me' } }

  it('starts the Unix shell as before', async () => {
    const { fake, terminals } = setup({ commands })
    await terminals.open('zsh', 80, 24, sink().value)
    expect(fake.calls[0]?.args).toContain('/bin/bash')
  })

  it('refuses PowerShell with a clear error and runs nothing', async () => {
    const { fake, terminals } = setup({ commands })
    await expect(terminals.open('powershell', 80, 24, sink().value)).rejects.toMatchObject({
      name: 'TermError',
      code: 'failed',
      message: 'that shell is not available on this laptop',
    })
    expect(fake.calls).toEqual([])
    expect(terminals.list()).toEqual([])
  })

  it('does not count the refused terminal against the limit', async () => {
    const { terminals } = setup({ commands })
    for (let i = 0; i < MAX_TERMINALS + 1; i++) {
      await expect(terminals.open('powershell', 80, 24, sink().value)).rejects.toMatchObject({
        code: 'failed',
      })
    }
  })

  it('attaches a surviving PowerShell session in the home folder instead of failing', async () => {
    const { fake, spawn, terminals } = setup({ commands })
    fake.results.push(ok(`${ID}\tpowershell\n`))
    await terminals.load()
    await terminals.attach(ID, 80, 24, sink().value)
    expect(spawn.spawned[0]?.options.cwd).toBe('/home/me')
  })
})

describe('attach and input', () => {
  async function opened() {
    const env = setup()
    const s = sink()
    const { id, attachment } = await env.terminals.open('zsh', 80, 24, s.value)
    const pty = env.spawn.spawned[0]?.pty
    if (!pty) throw new Error('no pty')
    return { ...env, s, id, attachment, pty }
  }

  it('refuses an id that is not a known session and runs nothing', async () => {
    const { fake, spawn, terminals } = setup()
    for (const hostile of ['; kill-server', '=x', '-t', '', ID]) {
      await expect(terminals.attach(hostile, 80, 24, sink().value)).rejects.toMatchObject({
        code: 'unknown',
      })
    }
    expect(fake.calls).toEqual([])
    expect(spawn.spawned).toEqual([])
  })

  it('attaches a second client to a surviving session', async () => {
    const { fake, spawn, terminals } = setup()
    fake.results.push(ok(`${ID}\tpowershell\n`))
    await terminals.load()
    const attachment = await terminals.attach(ID, 90, 40, sink().value)
    expect(spawn.spawned[0]?.args).toEqual(['-L', SOCKET, 'attach-session', '-t', `=${ID}`])
    expect(spawn.spawned[0]?.options.cwd).toBe('/mnt/c')
    expect(spawn.spawned[0]?.options.cols).toBe(90)
    attachment.write('ls\r')
    expect(spawn.spawned[0]?.pty.written).toEqual(['ls\r'])
  })

  it('writes input and resizes through the attachment', async () => {
    const { attachment, pty } = await opened()
    attachment.write('ls\r')
    attachment.resize(60, 30)
    expect(pty.written).toEqual(['ls\r'])
    expect(pty.resizes).toEqual([[60, 30]])
  })

  it('detach kills only the tmux client, drops pending output and ignores later input', async () => {
    const { s, timers, attachment, pty } = await opened()
    pty.emitData('pending')
    attachment.detach()
    attachment.detach()
    expect(pty.kills).toBe(1)
    attachment.write('late')
    attachment.resize(1, 1)
    pty.emitData('after')
    timers.advance(100)
    expect(pty.written).toEqual([])
    expect(pty.resizes).toEqual([])
    expect(s.out).toEqual([])
    pty.emitExit()
    await tick()
    expect(s.closed).toEqual([])
  })
})

describe('output batching', () => {
  async function attached() {
    const env = setup()
    const s = sink()
    await env.terminals.open('zsh', 80, 24, s.value)
    const pty = env.spawn.spawned[0]?.pty
    if (!pty) throw new Error('no pty')
    return { ...env, s, pty }
  }

  it('joins output that arrives within 30 ms into one message', async () => {
    const { s, pty, timers } = await attached()
    pty.emitData('a')
    timers.advance(10)
    pty.emitData('b')
    timers.advance(19)
    expect(s.out).toEqual([])
    timers.advance(1)
    expect(s.out).toEqual(['ab'])
  })

  it('tells the sink which terminal the output and the close belong to', async () => {
    const { s, pty, timers, fake } = await attached()
    pty.emitData('a')
    timers.advance(30)
    fake.results.push(ok(`${ID}\tzsh\n`))
    pty.emitExit()
    await tick()
    expect(s.ids).toEqual([ID, ID])
  })

  it('sends later output in a later message, in order', async () => {
    const { s, pty, timers } = await attached()
    pty.emitData('a')
    timers.advance(30)
    pty.emitData('b')
    timers.advance(30)
    expect(s.out).toEqual(['a', 'b'])
  })

  it('splits a large burst into pieces that fit the budget', async () => {
    const { s, pty, timers } = await attached()
    const burst = '\u0001'.repeat(OUTPUT_BUDGET)
    pty.emitData(burst)
    timers.advance(30)
    expect(s.out.length).toBeGreaterThan(5)
    expect(s.out.join('')).toBe(burst)
    for (const piece of s.out)
      expect(JSON.stringify(piece).length).toBeLessThanOrEqual(OUTPUT_BUDGET + 2)
  })

  it('keeps going when the sink rejects', async () => {
    const { s, pty, timers } = await attached()
    s.block(Promise.reject(new Error('publish failed')))
    pty.emitData('a')
    timers.advance(30)
    await tick()
    pty.emitData('b')
    timers.advance(30)
    expect(s.out).toEqual(['a', 'b'])
  })
})

describe('slow phone', () => {
  it('pauses the terminal when too much output is waiting and resumes when it drains', async () => {
    const env = setup()
    const s = sink()
    await env.terminals.open('zsh', 80, 24, s.value)
    const pty = env.spawn.spawned[0]?.pty
    if (!pty) throw new Error('no pty')
    let release: () => void = () => undefined
    s.block(new Promise<void>((resolve) => (release = resolve)))
    pty.emitData('x'.repeat(300 * 1024))
    expect(pty.pauses).toBe(0)
    pty.emitData('x'.repeat(300 * 1024))
    expect(pty.pauses).toBe(1)
    pty.emitData('x'.repeat(1000))
    expect(pty.pauses).toBe(1)
    env.timers.advance(30)
    expect(pty.resumes).toBe(0)
    release()
    await tick()
    expect(pty.resumes).toBe(1)
    pty.emitData('y')
    env.timers.advance(30)
    await tick()
    expect(pty.pauses).toBe(1)
    expect(pty.resumes).toBe(1)
  })

  it('does not resume while the backlog is still above the low mark', async () => {
    const env = setup()
    const s = sink()
    await env.terminals.open('zsh', 80, 24, s.value)
    const pty = env.spawn.spawned[0]?.pty
    if (!pty) throw new Error('no pty')
    const holds: (() => void)[] = []
    s.block(new Promise<void>((resolve) => holds.push(resolve)))
    pty.emitData('x'.repeat(600 * 1024))
    env.timers.advance(30)
    expect(pty.pauses).toBe(1)
    s.block(Promise.resolve())
    pty.emitData('y'.repeat(100 * 1024))
    env.timers.advance(30)
    await tick()
    expect(pty.resumes).toBe(0)
    for (const release of holds) release()
    await tick()
    expect(pty.resumes).toBe(1)
  })
})

describe('terminal exit', () => {
  async function attached() {
    const env = setup()
    const s = sink()
    const { id, attachment } = await env.terminals.open('zsh', 80, 24, s.value)
    const pty = env.spawn.spawned[0]?.pty
    if (!pty) throw new Error('no pty')
    return { ...env, s, id, attachment, pty }
  }

  it('flushes the last output, then reports the terminal gone when tmux no longer lists it', async () => {
    const { s, pty, fake, terminals, changes } = await attached()
    pty.emitData('bye\r\n')
    fake.results.push({ code: 1, stdout: '', stderr: 'no server running on /tmp/x' })
    pty.emitExit()
    await tick()
    expect(s.out).toEqual(['bye\r\n'])
    expect(s.closed).toEqual([true])
    expect(terminals.list()).toEqual([])
    expect(changes()).toBe(2)
    expect(fake.calls.at(-1)?.args).toEqual(
      tmux('list-sessions', '-F', '#{session_name}\t#{@cp_shell}\t#{@cp_owner}'),
    )
  })

  it('reports only a closed client when the session still exists', async () => {
    const { s, pty, fake, terminals, id, changes } = await attached()
    fake.results.push(ok(`${id}\tzsh\n`))
    pty.emitExit()
    await tick()
    expect(s.closed).toEqual([false])
    expect(terminals.list()).toEqual([{ id, shell: 'zsh' }])
    expect(changes()).toBe(1)
  })

  it('assumes the session exists when tmux cannot be asked', async () => {
    const { s, pty, fake, lines, terminals } = await attached()
    fake.results.push(new Error('boom'))
    pty.emitExit()
    await tick()
    expect(s.closed).toEqual([false])
    expect(terminals.list()).toHaveLength(1)
    expect(lines).toEqual(['term.refresh_failed code=Error'])
  })

  it('keeps other sessions in the list when one ends', async () => {
    const { s, pty, fake, terminals, id } = await attached()
    await terminals.open('powershell', 80, 24, sink().value)
    fake.results.push(ok(`${ID2}\tpowershell\n`))
    pty.emitExit()
    await tick()
    expect(s.closed).toEqual([true])
    expect(terminals.list()).toEqual([{ id: ID2, shell: 'powershell' }])
    expect(id).toBe(ID)
  })
})

describe('kill', () => {
  it('kills the session by exact name and forgets it', async () => {
    const { fake, terminals, changes } = setup()
    const { id } = await terminals.open('zsh', 80, 24, sink().value)
    await terminals.kill(id)
    expect(fake.calls.at(-1)?.args).toEqual(tmux('kill-session', '-t', `=${id}`))
    expect(terminals.list()).toEqual([])
    expect(changes()).toBe(2)
  })

  it('refuses an unknown id without running tmux', async () => {
    const { fake, terminals } = setup()
    await expect(terminals.kill('; kill-server')).rejects.toMatchObject({ code: 'unknown' })
    expect(fake.calls).toEqual([])
  })

  it('fails when tmux refuses and keeps the terminal listed', async () => {
    const { fake, terminals } = setup()
    const { id } = await terminals.open('zsh', 80, 24, sink().value)
    fake.results.push({ code: 1, stdout: '', stderr: 'boom' })
    await expect(terminals.kill(id)).rejects.toMatchObject({ code: 'failed' })
    expect(terminals.list()).toHaveLength(1)
  })
})

describe('read', () => {
  it('captures the newest rows joined and answers the newest whole lines', async () => {
    const { fake, terminals } = setup()
    const { id } = await terminals.open('zsh', 80, 24, sink().value)
    fake.results.push(ok('old\nsome  \n\n$ \n\n'))
    expect(await terminals.read(id)).toBe('old\nsome\n\n$')
    expect(fake.calls.at(-1)?.args).toEqual(
      tmux('capture-pane', '-p', '-J', '-t', `=${id}:`, '-S', '-499'),
    )
  })

  it('refuses an unknown id without running tmux', async () => {
    const { fake, terminals } = setup()
    await expect(terminals.read('; kill-server')).rejects.toMatchObject({ code: 'unknown' })
    expect(fake.calls).toEqual([])
  })

  it('fails when tmux refuses', async () => {
    const { fake, terminals } = setup()
    const { id } = await terminals.open('zsh', 80, 24, sink().value)
    fake.results.push({ code: 1, stdout: '', stderr: 'boom' })
    await expect(terminals.read(id)).rejects.toMatchObject({ code: 'failed' })
  })

  it('says too_large when the last line alone cannot fit one message', async () => {
    const { fake, terminals } = setup()
    const { id } = await terminals.open('zsh', 80, 24, sink().value)
    fake.results.push(ok(`${'a'.repeat(70_000)}\n`))
    await expect(terminals.read(id)).rejects.toMatchObject({ code: 'too_large' })
  })
})

describe('line', () => {
  const MARK = 'MARKMARKMARKMARKMARKMA'
  const mark = `cp-mark-${MARK}`
  // A 4 column screen of 4 rows with 2 rows of history: "aaaabbbbcc" wraps over rows 0 to 2, "dd" is row 3.
  const rows = ['hist', 'ory ', 'aaaa', 'bbbb', 'cc  ', 'dd  ']
  const joined = ['hist', 'ory', 'aaaabbbbcc', 'dd']
  const reply = (position = '', alternate = '0', height = 4) =>
    ok(
      `${position}|${height}|${alternate}\n${mark}\n${joined.join('\n')}\n${mark}\n${rows.join('\n')}\n`,
    )

  async function ask(row: number, answer = reply()) {
    const { fake, terminals } = setup({ ids: [ID, MARK] })
    const { id } = await terminals.open('zsh', 4, 4, sink().value)
    fake.results.push(answer)
    return { fake, id, text: terminals.line(id, row) }
  }

  it('reads the position and both captures in one tmux call', async () => {
    const { fake, id, text } = await ask(1)
    await text
    const call = fake.calls.at(-1)
    const t = ['-t', `=${id}:`]
    expect(call?.args).toEqual(
      tmux(
        ...[
          'display-message',
          '-p',
          ...t,
          '#{scroll_position}|#{pane_height}|#{alternate_on}',
          ';',
        ],
        ...['display-message', '-p', ...t, mark, ';'],
        ...['capture-pane', '-p', '-J', ...t, '-S', '-5000', ';'],
        ...['display-message', '-p', ...t, mark, ';'],
        ...['capture-pane', '-p', '-N', ...t, '-S', '-5000'],
      ),
    )
    expect(call?.options.maxOutput).toBe(8 * 1024 * 1024)
  })

  it('answers the whole line for any row of a wrapped line', async () => {
    for (const row of [0, 1, 2]) {
      expect(await (await ask(row)).text).toBe('aaaabbbbcc')
    }
  })

  it('answers a plain line and an unwrapped row', async () => {
    expect(await (await ask(3)).text).toBe('dd')
  })

  it('counts rows from the top of the scrolled view', async () => {
    // Scrolled up by 2: the view starts at "hist".
    expect(await (await ask(0, reply('2'))).text).toBe('hist')
    expect(await (await ask(3, reply('2'))).text).toBe('aaaabbbbcc')
  })

  it('falls back to the row text when the rows do not match the lines', async () => {
    const odd = ok(`|4|0\n${mark}\nzzz\n${mark}\n${rows.join('\n')}\n`)
    expect(await (await ask(3, odd)).text).toBe('dd')
  })

  it('refuses a row below the screen and a view further back than was captured', async () => {
    await expect((await ask(4)).text).rejects.toMatchObject({ code: 'failed' })
    await expect((await ask(0, reply('3'))).text).rejects.toMatchObject({ code: 'failed' })
  })

  it('refuses a full-screen program, whose rows tmux does not capture without -a', async () => {
    await expect((await ask(1, reply('', '1'))).text).rejects.toMatchObject({
      code: 'unsupported',
    })
  })

  it('fails on a tmux error or on output that has the wrong shape', async () => {
    await expect((await ask(1, { code: 1, stdout: '', stderr: 'x' })).text).rejects.toMatchObject({
      code: 'failed',
    })
    await expect((await ask(1, ok('3|4|0\n'))).text).rejects.toMatchObject({ code: 'failed' })
    await expect((await ask(1, ok(`x\n${mark}\n\n${mark}\n`))).text).rejects.toMatchObject({
      code: 'failed',
    })
  })

  it('says too_large when the line cannot fit one message', async () => {
    const long = 'a'.repeat(70_000)
    const answer = ok(`|1|0\n${mark}\n${long}\n${mark}\n${long}\n`)
    await expect((await ask(0, answer)).text).rejects.toMatchObject({ code: 'too_large' })
  })

  it('refuses an unknown id without running tmux', async () => {
    const { fake, terminals } = setup()
    await expect(terminals.line('; kill-server', 0)).rejects.toMatchObject({ code: 'unknown' })
    expect(fake.calls).toEqual([])
  })
})

describe('defaults', () => {
  it('uses the copypasta socket, zsh -l and powershell.exe -NoLogo', async () => {
    const fake = new FakeRun()
    const terminals = createTerminals({
      run: fake.run,
      spawnPty: new FakeSpawn().spawn,
      timers: new FakeTimers(),
      newId: () => ID,
      log: () => undefined,
      onChange: () => undefined,
      confPath: CONF,
      home: '/home/me',
      env: {},
    })
    await terminals.open('zsh', 80, 24, sink().value)
    await terminals.open('powershell', 80, 24, sink().value)
    const [zsh, powershell] = fake.calls.map((call) => call.args)
    expect(zsh?.slice(0, 4)).toEqual(['-L', 'copypasta', '-f', CONF])
    expect(zsh?.slice(zsh.indexOf('-c'), zsh.indexOf(';'))).toEqual(['-c', '/home/me', 'zsh', '-l'])
    expect(powershell?.slice(powershell.indexOf('-c'), powershell.indexOf(';'))).toEqual([
      '-c',
      '/mnt/c',
      '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      '-NoLogo',
    ])
  })
})

describe('paneSession', () => {
  it('names the terminal that a pane of the socket belongs to', async () => {
    const { fake, terminals } = setup()
    await terminals.open('zsh', 100, 30, sink().value)
    fake.results.push(ok(`${ID}\n`))
    expect(await terminals.paneSession('%7')).toBe(ID)
    expect(fake.calls.at(-1)?.args).toEqual(
      tmux('display-message', '-p', '-t', '%7', '#{session_name}'),
    )
  })

  it('knows nothing of a bad pane, a failed lookup or a session it did not open', async () => {
    const { fake, terminals } = setup()
    await terminals.open('zsh', 100, 30, sink().value)
    const calls = fake.calls.length
    expect(await terminals.paneSession('7; kill-server')).toBeUndefined()
    expect(fake.calls).toHaveLength(calls)
    fake.results.push({ code: 1, stdout: '', stderr: "can't find pane" })
    expect(await terminals.paneSession('%7')).toBeUndefined()
    fake.results.push(ok('other\n'))
    expect(await terminals.paneSession('%7')).toBeUndefined()
  })
})
