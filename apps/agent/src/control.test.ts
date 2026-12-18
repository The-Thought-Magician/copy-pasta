import { chmod, stat, writeFile } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { type ControlAgent, callControl, listenControl } from './control.ts'
import type { PairResult } from './pairing.ts'
import type { SendResult } from './transfers.ts'

type Calls = string[]

const ASKED = { id: 'a1', tool: 'Bash', term: null, label: null, at: 0, detail: '' }

function fakeAgent(overrides: Partial<ControlAgent> = {}): { agent: ControlAgent; calls: Calls } {
  const calls: Calls = []
  const agent: ControlAgent = {
    status: () => ({ sessions: 2, unlocked: 1, terminals: 3 }),
    devices: () => [
      {
        id: 'd1',
        name: 'Pixel',
        addedAt: 1_700_000_000_000,
        connected: true,
        unlocked: true,
        owner: true,
        lastSeen: null,
      },
      {
        id: 'd2',
        name: 'Old phone',
        addedAt: 1_600_000_000_000,
        connected: false,
        unlocked: false,
        owner: false,
        lastSeen: null,
      },
    ],
    revoke: async (id) => {
      calls.push(`revoke ${id}`)
      return id === 'd1'
    },
    setOwner: async (id) => {
      calls.push(`owner ${id}`)
      return id === 'd2'
    },
    activity: (device) => {
      calls.push(`activity ${device}`)
      return device === 'none'
        ? []
        : [
            {
              at: 1_700_000_000_000,
              id: 'd1',
              name: 'Pixel',
              action: 'file.received',
              detail: '2.0 KB',
            },
            { at: 1_700_000_060_000, id: 'd1', name: 'Pixel', action: 'clip.read', detail: '' },
          ]
    },
    sendText: async (text, secret) => {
      calls.push(`text ${text} ${secret}`)
      return 'Pixel'
    },
    sendFile: async (path) => {
      calls.push(`file ${path}`)
      return {
        name: 'f.txt',
        device: 'Pixel',
        done: Promise.resolve<SendResult>({ ok: true }),
        cancel: async () => undefined,
        watch: () => undefined,
      }
    },
    pair: async () => ({
      result: Promise.resolve<PairResult>({ ok: false, reason: 'x' }),
      cancel() {},
    }),
    notify: async (kind, ref) => {
      calls.push(`notify ${kind} ${JSON.stringify(ref)}`)
      return 1
    },
    ask: async (input) => {
      calls.push(`ask ${input.tool} ${input.waitMs} ${JSON.stringify(input.ref)}`)
      return {
        ask: ASKED,
        answer: Promise.resolve<'allow' | 'deny' | 'none'>('allow'),
        cancel: () => calls.push('cancel'),
      }
    },
    ...overrides,
  }
  return { agent, calls }
}

async function serve(agent: ControlAgent) {
  const dir = await scratchDir()
  const path = join(dir, 'c')
  const lines: string[] = []
  const server = await listenControl(path, {
    agent,
    qr: (text) => `QR[${text}]`,
    log: (event, fields) => lines.push(`${event} ${JSON.stringify(fields ?? {})}`),
  })
  return { dir, path, lines, server }
}

const quiet = { out: () => undefined, ask: async () => false }

describe('control socket', () => {
  it('is private to the owner', async () => {
    const { path, server } = await serve(fakeAgent().agent)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    await server.close()
  })

  it('prints why a feature is off after the counts', async () => {
    const status = () => ({ sessions: 0, unlocked: 0, terminals: 0, notes: ['screen is off: x'] })
    const { path, server } = await serve(fakeAgent({ status }).agent)
    const out: string[] = []
    await callControl(path, { cmd: 'status' }, { ...quiet, out: (t) => out.push(t) })
    expect(out.join('\n')).toBe('phones connected: 0\nunlocked: 0\nterminals: 0\nscreen is off: x')
    await server.close()
  })

  it('answers status', async () => {
    const { path, server } = await serve(fakeAgent().agent)
    const out: string[] = []
    const result = await callControl(path, { cmd: 'status' }, { ...quiet, out: (t) => out.push(t) })
    expect(result).toEqual({ ok: true })
    expect(out.join('\n')).toBe('phones connected: 2\nunlocked: 1\nterminals: 3')
    await server.close()
  })

  it('lists devices', async () => {
    const { path, server } = await serve(fakeAgent().agent)
    const out: string[] = []
    await callControl(path, { cmd: 'devices' }, { ...quiet, out: (t) => out.push(t) })
    expect(out).toEqual([
      'd1  Pixel  2023-11-14  unlocked  owner',
      'd2  Old phone  2020-09-13  offline',
    ])
    await server.close()
  })

  it('makes a device the owner', async () => {
    const { agent, calls } = fakeAgent()
    const { path, server } = await serve(agent)
    expect(await callControl(path, { cmd: 'owner', id: 'd2' }, quiet)).toEqual({
      ok: true,
      text: 'd2 is now the owner',
    })
    expect(await callControl(path, { cmd: 'owner', id: 'x' }, quiet)).toEqual({
      ok: false,
      text: 'no device with id x',
    })
    expect(calls).toEqual(['owner d2', 'owner x'])
    await server.close()
  })

  it('prints the activity, one line each, with the time in UTC', async () => {
    const { agent, calls } = fakeAgent()
    const { path, server } = await serve(agent)
    const out: string[] = []
    await callControl(
      path,
      { cmd: 'activity', device: 'd1' },
      { ...quiet, out: (t) => out.push(t) },
    )
    expect(out).toEqual([
      '2023-11-14 22:13:20  Pixel  received a file (2.0 KB)',
      '2023-11-14 22:14:20  Pixel  read the clipboard',
    ])
    expect(calls).toEqual(['activity d1'])
    await server.close()
  })

  it('says so when nothing has been logged', async () => {
    const { path, server } = await serve(fakeAgent().agent)
    const out: string[] = []
    await callControl(
      path,
      { cmd: 'activity', device: 'none' },
      { ...quiet, out: (t) => out.push(t) },
    )
    expect(out).toEqual(['nothing has been logged yet'])
    await server.close()
  })

  it('says so when there are no devices', async () => {
    const { path, server } = await serve(fakeAgent({ devices: () => [] }).agent)
    const out: string[] = []
    await callControl(path, { cmd: 'devices' }, { ...quiet, out: (t) => out.push(t) })
    expect(out).toEqual(['no devices are paired'])
    await server.close()
  })

  it('shows a connected phone that is locked', async () => {
    const { path, server } = await serve(
      fakeAgent({
        devices: () => [
          {
            id: 'd',
            name: 'P',
            addedAt: 0,
            connected: true,
            unlocked: false,
            owner: false,
            lastSeen: 5,
          },
        ],
      }).agent,
    )
    const out: string[] = []
    await callControl(path, { cmd: 'devices' }, { ...quiet, out: (t) => out.push(t) })
    expect(out).toEqual(['d  P  1970-01-01  locked'])
    await server.close()
  })

  it('revokes a device, or says it is unknown', async () => {
    const { agent, calls } = fakeAgent()
    const { path, server } = await serve(agent)
    expect(await callControl(path, { cmd: 'revoke', id: 'd1' }, quiet)).toEqual({
      ok: true,
      text: 'revoked d1',
    })
    expect(await callControl(path, { cmd: 'revoke', id: 'zz' }, quiet)).toEqual({
      ok: false,
      text: 'no device with id zz',
    })
    expect(calls).toEqual(['revoke d1', 'revoke zz'])
    await server.close()
  })

  it('sends text with the secret flag and reports the phone', async () => {
    const { agent, calls } = fakeAgent()
    const { path, server } = await serve(agent)
    const text = 'line one\r\n"quoted" \u{1f600}\n'
    expect(await callControl(path, { cmd: 'send-text', text, secret: true }, quiet)).toEqual({
      ok: true,
      text: 'sent to Pixel',
    })
    expect(calls).toEqual([`text ${text} true`])
    await server.close()
  })

  it('reports why sending failed', async () => {
    const { path, server } = await serve(
      fakeAgent({
        sendText: async () => {
          throw new Error('no phone is connected and unlocked')
        },
      }).agent,
    )
    expect(await callControl(path, { cmd: 'send-text', text: 'x', secret: false }, quiet)).toEqual({
      ok: false,
      text: 'no phone is connected and unlocked',
    })
    await server.close()
  })

  it('reports a failure that is not an Error object', async () => {
    const { path, server } = await serve(
      fakeAgent({
        sendText: async () => {
          throw 'plain'
        },
      }).agent,
    )
    expect(await callControl(path, { cmd: 'send-text', text: 'x', secret: false }, quiet)).toEqual({
      ok: false,
      text: 'failed',
    })
    await server.close()
  })

  it('sends a file and waits for the phone to finish', async () => {
    const { agent, calls } = fakeAgent()
    const { path, server } = await serve(agent)
    const out: string[] = []
    const result = await callControl(
      path,
      { cmd: 'send-file', path: '/home/me/f.txt' },
      { ...quiet, out: (t) => out.push(t) },
    )
    expect(result).toEqual({ ok: true, text: 'sent f.txt to Pixel' })
    expect(out).toEqual(['sending f.txt to Pixel'])
    expect(calls).toEqual(['file /home/me/f.txt'])
    await server.close()
  })

  it('says when the phone goes away and comes back', async () => {
    const { path, server } = await serve(
      fakeAgent({
        sendFile: async () => ({
          name: 'f.txt',
          device: 'Pixel',
          done: new Promise<SendResult>((resolve) => setTimeout(() => resolve({ ok: true }), 50)),
          cancel: async () => undefined,
          watch: (listener) => {
            setTimeout(() => listener('waiting'), 10)
            setTimeout(() => listener('sending'), 30)
          },
        }),
      }).agent,
    )
    const out: string[] = []
    await callControl(path, { cmd: 'send-file', path: '/x' }, { ...quiet, out: (t) => out.push(t) })
    expect(out).toEqual([
      'sending f.txt to Pixel',
      'the phone disconnected; waiting up to 10 minutes for it to come back and unlock',
      'the phone is back; sending again',
    ])
    await server.close()
  })

  it('reports a file transfer that failed', async () => {
    const { path, server } = await serve(
      fakeAgent({
        sendFile: async () => ({
          name: 'f.txt',
          device: 'Pixel',
          done: Promise.resolve<SendResult>({ ok: false, reason: 'disconnected' }),
          cancel: async () => undefined,
          watch: () => undefined,
        }),
      }).agent,
    )
    expect(await callControl(path, { cmd: 'send-file', path: '/x' }, quiet)).toEqual({
      ok: false,
      text: 'not sent: disconnected',
    })
    await server.close()
  })

  it('cancels a file transfer when the CLI goes away', async () => {
    let cancelled = false
    let started: () => void = () => undefined
    const begun = new Promise<void>((resolve) => (started = resolve))
    const { path, server } = await serve(
      fakeAgent({
        sendFile: async () => {
          started()
          return {
            name: 'f.txt',
            device: 'Pixel',
            done: new Promise<SendResult>(() => undefined),
            cancel: async () => {
              cancelled = true
            },
            watch: () => undefined,
          }
        },
      }).agent,
    )
    const { connect } = await import('node:net')
    const socket = connect(path)
    socket.on('error', () => undefined)
    socket.write(`${JSON.stringify({ cmd: 'send-file', path: '/x' })}\n`)
    await begun
    await new Promise((resolve) => setTimeout(resolve, 20))
    socket.destroy()
    await vi.waitFor(() => expect(cancelled).toBe(true))
    await server.close()
  })

  describe('pairing', () => {
    it('shows the offer, asks the owner and reports the result', async () => {
      let asked: { name: string; code: string } | undefined
      const { agent } = fakeAgent({
        pair: async (io) => {
          io.show({ url: 'https://x.example/#pair=abc', code: 'abc', expiresAt: 1 })
          return {
            result: io
              .confirm({ name: 'Pixel', code: '123456' })
              .then<PairResult>((yes) =>
                yes
                  ? { ok: true, name: 'Pixel', deviceId: 'd1' }
                  : { ok: false, reason: 'refused' },
              ),
            cancel() {},
          }
        },
      })
      const { path, server } = await serve(agent)
      const out: string[] = []
      const result = await callControl(
        path,
        { cmd: 'pair' },
        {
          out: (t) => out.push(t),
          ask: async (info) => {
            asked = info
            return true
          },
        },
      )
      expect(asked).toEqual({ name: 'Pixel', code: '123456' })
      expect(out).toContain('QR[https://x.example/#pair=abc]')
      expect(out.join('\n')).toContain('abc')
      expect(out.filter((line) => line.includes('https://'))).toEqual([
        'QR[https://x.example/#pair=abc]',
      ])
      expect(result).toEqual({ ok: true, text: 'paired Pixel (d1)' })
      await server.close()
    })

    it('reports a refusal', async () => {
      const { agent } = fakeAgent({
        pair: async (io) => ({
          result: io.confirm({ name: 'P', code: '1' }).then<PairResult>(() => ({
            ok: false,
            reason: 'refused',
          })),
          cancel() {},
        }),
      })
      const { path, server } = await serve(agent)
      expect(await callControl(path, { cmd: 'pair' }, quiet)).toEqual({
        ok: false,
        text: 'not paired: refused',
      })
      await server.close()
    })

    it('cancels the offer when the CLI goes away while waiting', async () => {
      let cancelled = false
      let started: () => void = () => undefined
      const begun = new Promise<void>((resolve) => (started = resolve))
      const { agent } = fakeAgent({
        pair: async () => {
          started()
          return {
            result: new Promise<PairResult>(() => undefined),
            cancel: () => (cancelled = true),
          }
        },
      })
      const { path, server } = await serve(agent)
      const { connect } = await import('node:net')
      const socket = connect(path)
      socket.on('error', () => undefined)
      socket.write(`${JSON.stringify({ cmd: 'pair' })}\n`)
      await begun
      socket.destroy()
      await vi.waitFor(() => expect(cancelled).toBe(true))
      await server.close()
    })

    it('answers no for the owner when the CLI goes away during the question', async () => {
      let answer: Promise<boolean> | undefined
      let cancelled = false
      const { agent } = fakeAgent({
        pair: async (io) => {
          answer = io.confirm({ name: 'P', code: '1' })
          return {
            result: new Promise<PairResult>(() => undefined),
            cancel: () => (cancelled = true),
          }
        },
      })
      const { path, server } = await serve(agent)
      const { connect } = await import('node:net')
      const socket = connect(path)
      socket.on('error', () => undefined)
      socket.write(`${JSON.stringify({ cmd: 'pair' })}\n`)
      await new Promise<void>((resolve) => socket.once('data', () => resolve()))
      socket.destroy()
      expect(await answer).toBe(false)
      await vi.waitFor(() => expect(cancelled).toBe(true))
      await server.close()
    })

    it('still cancels the offer when the CLI left before the offer started', async () => {
      let cancelled = false
      let started: () => void = () => undefined
      const begun = new Promise<void>((resolve) => (started = resolve))
      let release: () => void = () => undefined
      const held = new Promise<void>((resolve) => (release = resolve))
      const { agent } = fakeAgent({
        pair: async (io) => {
          started()
          await held
          io.show({ url: 'u', code: 'c', expiresAt: 1 })
          return {
            result: new Promise<PairResult>(() => undefined),
            cancel: () => (cancelled = true),
          }
        },
      })
      const { path, server } = await serve(agent)
      const { connect } = await import('node:net')
      const socket = connect(path)
      socket.on('error', () => undefined)
      socket.write(`${JSON.stringify({ cmd: 'pair' })}\n`)
      await begun
      socket.destroy()
      await vi.waitFor(async () => {
        const open = await new Promise<number>((resolve, reject) =>
          server.server.getConnections((error, count) => (error ? reject(error) : resolve(count))),
        )
        expect(open).toBe(0)
      })
      release()
      await vi.waitFor(() => expect(cancelled).toBe(true))
      await server.close()
    })

    it('reports an offer that could not be started', async () => {
      const { path, server } = await serve(
        fakeAgent({
          pair: async () => {
            throw new Error('an offer is already waiting')
          },
        }).agent,
      )
      expect(await callControl(path, { cmd: 'pair' }, quiet)).toEqual({
        ok: false,
        text: 'an offer is already waiting',
      })
      await server.close()
    })

    it('ignores an answer nobody asked for', async () => {
      const { path, server } = await serve(fakeAgent().agent)
      const { connect } = await import('node:net')
      const socket = connect(path)
      socket.on('error', () => undefined)
      socket.write(`${JSON.stringify({ t: 'answer', yes: true })}\n`)
      socket.write(`${JSON.stringify({ cmd: 'status' })}\n`)
      const text = await new Promise<string>((resolve) => {
        let all = ''
        socket.on('data', (chunk) => {
          all += chunk.toString()
          if (all.includes('"end"')) resolve(all)
        })
      })
      expect(text).toContain('phones connected')
      socket.destroy()
      await server.close()
    })
  })

  describe('bad requests', () => {
    async function raw(path: string, bytes: string): Promise<string> {
      const { connect } = await import('node:net')
      const socket = connect(path)
      socket.on('error', () => undefined)
      socket.write(bytes)
      return new Promise((resolve) => {
        let all = ''
        socket.on('data', (chunk) => (all += chunk.toString()))
        socket.on('close', () => resolve(all))
      })
    }

    it.each([
      ['text that is not JSON', 'nonsense\n'],
      ['an unknown command', '{"cmd":"rm"}\n'],
      ['a revoke without an id', '{"cmd":"revoke"}\n'],
      ['a send-text without text', '{"cmd":"send-text","secret":false}\n'],
      ['a send-file with a relative path', '{"cmd":"send-file","path":"rel"}\n'],
      ['an extra field', '{"cmd":"status","x":1}\n'],
    ])('rejects %s and ends the connection', async (_name, bytes) => {
      const { path, server, lines } = await serve(fakeAgent().agent)
      const reply = await raw(path, bytes)
      expect(reply).toContain('"ok":false')
      expect(lines.some((l) => l.startsWith('control.rejected'))).toBe(true)
      await server.close()
    })

    it('drops a connection that sends a line that is too long', async () => {
      const { path, server } = await serve(fakeAgent().agent)
      const reply = await raw(path, 'x'.repeat(2 * 1024 * 1024))
      expect(reply).toBe('')
      await server.close()
    })

    it('does not start a second command on the same connection', async () => {
      const { path, server } = await serve(fakeAgent().agent)
      const reply = await raw(path, '{"cmd":"status"}\n{"cmd":"status"}\n')
      expect(reply.match(/"t":"end"/g)).toHaveLength(1)
      await server.close()
    })

    it('logs a socket error without crashing', async () => {
      const { path, server, lines } = await serve(fakeAgent().agent)
      server.server.on('connection', (socket) =>
        socket.destroy(Object.assign(new Error('x'), { code: 'EPIPE' })),
      )
      const { connect } = await import('node:net')
      const socket = connect(path)
      socket.on('error', () => undefined)
      socket.on('error', () => undefined)
      await vi.waitFor(() => expect(lines).toContain('control.error {"code":"EPIPE"}'))
      await server.close()
    })
  })

  describe('starting up', () => {
    it('replaces a socket file left by a dead process', async () => {
      const dir = await scratchDir()
      const path = join(dir, 'c')
      const stale = createServer()
      await new Promise<void>((resolve) => stale.listen(path, resolve))
      await new Promise<void>((resolve) => {
        stale.close(() => resolve())
      })
      await writeFile(path, '')
      const server = await listenControl(path, {
        agent: fakeAgent().agent,
        qr: () => '',
        log: () => undefined,
      })
      expect(await callControl(path, { cmd: 'status' }, quiet)).toEqual({ ok: true })
      await server.close()
    })

    it('refuses to start while another agent is listening', async () => {
      const { path, server } = await serve(fakeAgent().agent)
      await expect(
        listenControl(path, { agent: fakeAgent().agent, qr: () => '', log: () => undefined }),
      ).rejects.toThrow('the agent is already running')
      await server.close()
    })

    it('stops with a clear error when the path cannot be used', async () => {
      const dir = await scratchDir()
      await expect(
        listenControl(join(dir, 'missing', 'c'), {
          agent: fakeAgent().agent,
          qr: () => '',
          log: () => undefined,
        }),
      ).rejects.toThrow()
    })

    it('stops with the system error when a folder of the path is a file', async () => {
      // A relative path keeps this under the length limit wherever the repository is checked out.
      await expect(
        listenControl('package.json/s', {
          agent: fakeAgent().agent,
          qr: () => '',
          log: () => undefined,
        }),
      ).rejects.toThrow('ENOTDIR')
    })

    it('refuses a path that is too long for a Unix socket, which macOS limits to 103 bytes', async () => {
      const long = `/${'a'.repeat(103)}`
      const deps = { agent: fakeAgent().agent, qr: () => '', log: () => undefined }
      await expect(listenControl(long, deps)).rejects.toThrow(
        'the control socket path is too long; use a shorter home folder',
      )
      await expect(listenControl(`/${'é'.repeat(52)}`, deps)).rejects.toThrow('too long')
    })

    it('removes the socket file when it closes', async () => {
      const { path, server } = await serve(fakeAgent().agent)
      await server.close()
      await expect(stat(path)).rejects.toThrow()
    })

    it('tolerates a socket file that is already gone at close', async () => {
      const { path, server } = await serve(fakeAgent().agent)
      const { rm } = await import('node:fs/promises')
      await rm(path)
      await server.close()
    })
  })

  describe('the client', () => {
    it('explains that the agent is not running', async () => {
      const dir = await scratchDir()
      await expect(callControl(join(dir, 'c'), { cmd: 'status' }, quiet)).rejects.toThrow(
        'the agent is not running',
      )
    })

    it('passes on an error that is not about a missing agent', async () => {
      const dir = await scratchDir()
      const file = join(dir, 'file')
      await writeFile(file, '')
      await expect(callControl(join(file, 'c'), { cmd: 'status' }, quiet)).rejects.toThrow(
        'ENOTDIR',
      )
    })

    it('explains it when the socket file is stale', async () => {
      const dir = await scratchDir()
      const path = join(dir, 'c')
      await writeFile(path, '')
      await chmod(path, 0o600)
      await expect(callControl(path, { cmd: 'status' }, quiet)).rejects.toThrow()
    })

    it('fails when the agent hangs up without an answer', async () => {
      const dir = await scratchDir()
      const path = join(dir, 'c')
      const hangup = createServer((socket) => {
        socket.resume()
        socket.end()
      })
      await new Promise<void>((resolve) => hangup.listen(path, resolve))
      await expect(callControl(path, { cmd: 'status' }, quiet)).rejects.toThrow(
        'the agent closed the connection',
      )
      await new Promise<void>((resolve) => hangup.close(() => resolve()))
    })

    it('ignores lines it does not understand', async () => {
      const dir = await scratchDir()
      const path = join(dir, 'c')
      const odd = createServer((socket) => {
        socket.resume()
        socket.write('garbage\n{"t":"weird"}\n{"t":"end","ok":true}\n')
        socket.end()
      })
      await new Promise<void>((resolve) => odd.listen(path, resolve))
      expect(await callControl(path, { cmd: 'status' }, quiet)).toEqual({ ok: true })
      await new Promise<void>((resolve) => odd.close(() => resolve()))
    })
  })
})

describe('notify and ask', () => {
  it('pushes a kind, for a terminal when it is named', async () => {
    const { agent, calls } = fakeAgent()
    const { path, server } = await serve(agent)
    expect(await callControl(path, { cmd: 'notify', kind: 'done' }, quiet)).toEqual({
      ok: true,
      text: 'sent to 1 device',
    })
    await callControl(path, { cmd: 'notify', kind: 'needs', terminal: { pane: '%3' } }, quiet)
    expect(calls).toEqual(['notify done undefined', 'notify needs {"pane":"%3"}'])
    await server.close()
  })

  it('says devices when it is not one', async () => {
    const { agent } = fakeAgent({ notify: async () => 0 })
    const { path, server } = await serve(agent)
    expect(await callControl(path, { cmd: 'notify', kind: 'command' }, quiet)).toEqual({
      ok: true,
      text: 'sent to 0 devices',
    })
    await server.close()
  })

  it('answers an ask with the decision', async () => {
    const { agent, calls } = fakeAgent()
    const { path, server } = await serve(agent)
    const request = {
      cmd: 'ask',
      tool: 'Bash',
      detail: 'ls',
      seconds: 5,
      terminal: { id: 'T' },
    } as const
    expect(await callControl(path, request, quiet)).toEqual({ ok: true, text: 'allow' })
    expect(calls).toEqual(['ask Bash 5000 {"id":"T"}'])
    await server.close()
  })

  it('passes the folder, the session and what the rules look at to the agent', async () => {
    const seen: object[] = []
    const { agent } = fakeAgent({
      ask: async (input) => {
        seen.push(input)
        return { ask: ASKED, answer: Promise.resolve('none' as const), cancel() {} }
      },
    })
    const { path, server } = await serve(agent)
    const request = {
      cmd: 'ask',
      tool: 'Edit',
      detail: 'x',
      seconds: 5,
      cwd: '/home/me/app',
      session: 'abc',
      command: 'ls',
      path: '/home/me/app/a.ts',
    } as const
    await callControl(path, request, quiet)
    expect(seen).toEqual([
      {
        tool: 'Edit',
        detail: 'x',
        waitMs: 5000,
        cwd: '/home/me/app',
        session: 'abc',
        command: 'ls',
        path: '/home/me/app/a.ts',
      },
    ])
    await server.close()
  })

  it('stops asking when the hook goes away', async () => {
    let cancelled = false
    let release: (value: 'none') => void = () => undefined
    const { agent } = fakeAgent({
      ask: async () => ({
        ask: ASKED,
        answer: new Promise<'none'>((resolve) => {
          release = resolve
        }),
        cancel: () => {
          cancelled = true
          release('none')
        },
      }),
    })
    const { path, server } = await serve(agent)
    const socket = connect(path)
    socket.on('error', () => undefined)
    socket.write(`${JSON.stringify({ cmd: 'ask', tool: 'Bash', detail: '', seconds: 5 })}\n`)
    await vi.waitFor(() => expect(server.server.listening).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 50))
    socket.destroy()
    await vi.waitFor(() => expect(cancelled).toBe(true))
    await server.close()
  })

  it('refuses a bad tool name, a long wait and a bad pane', async () => {
    const { agent } = fakeAgent()
    const { path, server } = await serve(agent)
    for (const bad of [
      { cmd: 'ask', tool: 'rm -rf', detail: '', seconds: 5 },
      { cmd: 'ask', tool: 'Bash', detail: '', seconds: 99999 },
      { cmd: 'notify', kind: 'done', terminal: { pane: '3; x' } },
      { cmd: 'notify', kind: 'loud' },
    ]) {
      expect(await callControl(path, bad as never, quiet)).toEqual({
        ok: false,
        text: 'unknown request',
      })
    }
    await server.close()
  })
})
