import { describe, expect, it } from 'vitest'
import { parseArgs, runCli } from './cli.ts'
import type { ControlRequest, ControlResult } from './control.ts'
import { hooksJson } from './hooks.ts'

describe('parseArgs for notify, ask and hooks', () => {
  it.each([
    [['notify', 'needs'], { kind: 'notify', push: 'needs', terminal: undefined }],
    [['notify', 'done', '--terminal', '%3'], { kind: 'notify', push: 'done', terminal: '%3' }],
    [['notify', 'command', '--terminal', ''], { kind: 'notify', push: 'command', terminal: '' }],
    [['ask'], { kind: 'ask', terminal: undefined, seconds: 120 }],
    [['ask', '--wait', '30', '--terminal', 'T'], { kind: 'ask', terminal: 'T', seconds: 30 }],
    [['hooks', 'print'], { kind: 'hooks' }],
  ])('reads %j', (argv, expected) => {
    expect(parseArgs(argv)).toEqual(expected)
  })

  it.each([
    ['notify'],
    ['notify', 'loud'],
    ['notify', 'done', '--terminal'],
    ['notify', 'done', '--wait', '5'],
    ['notify', 'done', '--terminal', 'a', '--terminal', 'b'],
    ['notify', 'done', 'extra'],
    ['ask', '--wait', 'soon'],
    ['ask', '--wait', '0'],
    ['ask', '--wait', '99999'],
    ['ask', '--wait', '1.5'],
    ['ask', 'now'],
    ['hooks'],
    ['hooks', 'install'],
    ['hooks', 'print', 'x'],
  ])('refuses %j', (...argv) => {
    expect(parseArgs(argv).kind).toBe('error')
  })
})

function rig(
  options: {
    result?: ControlResult
    failure?: Error
    stdin?: string
    tty?: boolean
    tmux?: string
  } = {},
) {
  const out: string[] = []
  const err: string[] = []
  const requests: ControlRequest[] = []
  let reads = 0
  const env = {
    out: (text: string) => out.push(text),
    err: (text: string) => err.push(text),
    cwd: '/home/me',
    readStdin: async () => {
      reads += 1
      return options.stdin ?? ''
    },
    tmux: options.tmux,
    stdinIsTty: options.tty ?? false,
    call: async (request: ControlRequest) => {
      requests.push(request)
      if (options.failure) throw options.failure
      return options.result ?? { ok: true, text: 'none' }
    },
    ask: async () => false,
    serve: async () => undefined,
    init: async () => undefined,
    relaySecret: async () => '',
    helper: async () => ({ ok: true, text: '' }),
    write: () => undefined,
    turn: async () => ({ ok: true, text: '' }),
  }
  return { env, out, err, requests, reads: () => reads }
}

const COPYPASTA = '/tmp/tmux-1000/copypasta,4242,0'

describe('runCli hooks print', () => {
  it('prints the hooks and contacts nothing', async () => {
    const r = rig()
    expect(await runCli(['hooks', 'print'], r.env)).toBe(0)
    expect(r.out).toEqual([hooksJson()])
    expect(r.requests).toEqual([])
  })
})

describe('runCli notify', () => {
  it('sends the kind and a pane of the copypasta socket', async () => {
    const r = rig({ tmux: COPYPASTA, result: { ok: true, text: 'sent to 1 device' } })
    expect(await runCli(['notify', 'done', '--terminal', '%3'], r.env)).toBe(0)
    expect(r.requests).toEqual([{ cmd: 'notify', kind: 'done', terminal: { pane: '%3' } }])
    expect(r.out).toEqual(['sent to 1 device'])
  })

  it('leaves out a pane of somebody else tmux, an empty one and a missing one', async () => {
    for (const argv of [
      ['notify', 'needs', '--terminal', '%3'],
      ['notify', 'needs', '--terminal', ''],
      ['notify', 'needs'],
    ]) {
      const r = rig({ tmux: '/tmp/tmux-1000/default,1,0' })
      expect(await runCli(argv, r.env)).toBe(0)
      expect(r.requests).toEqual([{ cmd: 'notify', kind: 'needs' }])
    }
  })

  it('sends a terminal id as it is', async () => {
    const r = rig()
    await runCli(['notify', 'command', '--terminal', 'AAAAAAAAAAAAAAAAAAAAAA'], r.env)
    expect(r.requests).toEqual([
      { cmd: 'notify', kind: 'command', terminal: { id: 'AAAAAAAAAAAAAAAAAAAAAA' } },
    ])
  })

  it('says why on stderr but exits 0 when the agent is not running, so a hook does not fail', async () => {
    const r = rig({ failure: new Error('the agent is not running') })
    expect(await runCli(['notify', 'done'], r.env)).toBe(0)
    expect(r.err).toEqual(['the agent is not running'])
    const odd = rig({ failure: 'text' as unknown as Error })
    expect(await runCli(['notify', 'done'], odd.env)).toBe(0)
    expect(odd.err).toEqual(['failed'])
  })

  it('says why on stderr but exits 0 when the agent refuses', async () => {
    const r = rig({ result: { ok: false, text: 'notifications are not set up on this laptop' } })
    expect(await runCli(['notify', 'done'], r.env)).toBe(0)
    expect(r.err).toEqual(['notifications are not set up on this laptop'])
  })
})

describe('runCli ask', () => {
  const hook = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } })

  it('asks with the tool and prints the decision for Claude Code', async () => {
    const r = rig({ stdin: hook, tmux: COPYPASTA, result: { ok: true, text: 'allow' } })
    expect(await runCli(['ask', '--terminal', '%2', '--wait', '60'], r.env)).toBe(0)
    expect(r.requests).toEqual([
      {
        cmd: 'ask',
        tool: 'Bash',
        detail: 'ls',
        command: 'ls',
        seconds: 60,
        terminal: { pane: '%2' },
      },
    ])
    expect(JSON.parse(r.out[0] as string).hookSpecificOutput.decision.behavior).toBe('allow')
    expect(r.out).toHaveLength(1)
  })

  it('passes the folder, the session and what the rules look at', async () => {
    const full = JSON.stringify({
      tool_name: 'Read',
      cwd: '/home/me/app',
      session_id: 'abc',
      tool_input: { file_path: '/home/me/app/a.ts' },
    })
    const r = rig({ stdin: full, result: { ok: true, text: 'none' } })
    await runCli(['ask', '--wait', '60'], r.env)
    expect(r.requests).toEqual([
      {
        cmd: 'ask',
        tool: 'Read',
        detail: '/home/me/app/a.ts\n{"file_path":"/home/me/app/a.ts"}',
        cwd: '/home/me/app',
        session: 'abc',
        path: '/home/me/app/a.ts',
        seconds: 60,
      },
    ])
    const bash = rig({
      stdin: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' } }),
      result: { ok: true, text: 'none' },
    })
    await runCli(['ask', '--wait', '60'], bash.env)
    expect(bash.requests[0]).toMatchObject({ command: 'git status' })
  })

  it('prints a deny', async () => {
    const r = rig({ stdin: hook, result: { ok: true, text: 'deny' } })
    await runCli(['ask'], r.env)
    expect(JSON.parse(r.out[0] as string).hookSpecificOutput.decision.behavior).toBe('deny')
  })

  it('prints nothing when nobody answered, so that Claude Code asks on the laptop', async () => {
    for (const result of [{ ok: true, text: 'none' }, { ok: true }, { ok: true, text: 'maybe' }]) {
      const r = rig({ stdin: hook, result })
      expect(await runCli(['ask'], r.env)).toBe(0)
      expect(r.out).toEqual([])
    }
  })

  it('never blocks Claude Code: a refusal or a missing agent prints nothing on stdout and exits 0', async () => {
    const refused = rig({
      stdin: hook,
      result: { ok: false, text: 'too many questions are waiting' },
    })
    expect(await runCli(['ask'], refused.env)).toBe(0)
    expect(refused.out).toEqual([])
    expect(refused.err).toEqual(['too many questions are waiting'])
    const silent = rig({ stdin: hook, result: { ok: false } })
    expect(await runCli(['ask'], silent.env)).toBe(0)
    expect(silent.err).toEqual([])
    const down = rig({ stdin: hook, failure: new Error('the agent is not running') })
    expect(await runCli(['ask'], down.env)).toBe(0)
    expect(down.out).toEqual([])
    expect(down.err).toEqual(['the agent is not running'])
    const odd = rig({ stdin: hook, failure: 'text' as unknown as Error })
    expect(await runCli(['ask'], odd.env)).toBe(0)
    expect(odd.err).toEqual(['failed'])
  })

  it('does not wait for input on a terminal', async () => {
    const r = rig({ tty: true })
    await runCli(['ask'], r.env)
    expect(r.reads()).toBe(0)
    expect(r.requests).toEqual([{ cmd: 'ask', tool: 'Tool', detail: '', seconds: 120 }])
  })

  it('asks with a plain name when the input is not what Claude Code sends', async () => {
    const r = rig({ stdin: 'not json' })
    await runCli(['ask'], r.env)
    expect(r.requests[0]).toMatchObject({ tool: 'Tool', detail: '' })
  })
})
