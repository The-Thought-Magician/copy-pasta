import { describe, expect, it } from 'vitest'
import { askYesNo, HELP, parseArgs, runCli } from './cli.ts'
import type { ControlRequest, ControlResult } from './control.ts'

const TURN_USAGE =
  'turn needs one of: install --name <host> [--relay-ports a-b] [--domain d], uninstall, status, test, secret [--print-for-vercel], ddns set [--ip-service <https url>]'

describe('parseArgs', () => {
  it.each([
    [[], { kind: 'help' }],
    [['--help'], { kind: 'help' }],
    [['-h'], { kind: 'help' }],
    [['help'], { kind: 'help' }],
    [['serve'], { kind: 'serve' }],
    [['init'], { kind: 'init' }],
    [['relay-secret'], { kind: 'relay-secret' }],
    [['pair'], { kind: 'request', request: { cmd: 'pair' } }],
    [['devices'], { kind: 'request', request: { cmd: 'devices' } }],
    [['status'], { kind: 'request', request: { cmd: 'status' } }],
    [['revoke', 'abc'], { kind: 'request', request: { cmd: 'revoke', id: 'abc' } }],
    [['owner', 'abc'], { kind: 'request', request: { cmd: 'owner', id: 'abc' } }],
    [['activity'], { kind: 'request', request: { cmd: 'activity' } }],
    [
      ['activity', '--device', 'abc'],
      { kind: 'request', request: { cmd: 'activity', device: 'abc' } },
    ],
    [['send', 'a.txt'], { kind: 'send', path: 'a.txt' }],
    [['send-text'], { kind: 'send-text', secret: false }],
    [['send-text', '--secret'], { kind: 'send-text', secret: true }],
    [['helper', 'install'], { kind: 'helper', action: 'install' }],
    [['helper', 'clear-pin'], { kind: 'helper', action: 'clear-pin' }],
    [
      ['turn', 'install', '--name', 'turn.example.com'],
      { kind: 'turn', request: { action: 'install', name: 'turn.example.com' } },
    ],
    [
      [
        'turn',
        'install',
        '--relay-ports',
        '50000-50009',
        '--domain',
        'example.com',
        '--name',
        'a.b.example.com',
      ],
      {
        kind: 'turn',
        request: {
          action: 'install',
          name: 'a.b.example.com',
          relayPorts: '50000-50009',
          domain: 'example.com',
        },
      },
    ],
    [['turn', 'uninstall'], { kind: 'turn', request: { action: 'uninstall' } }],
    [['turn', 'status'], { kind: 'turn', request: { action: 'status' } }],
    [['turn', 'test'], { kind: 'turn', request: { action: 'test' } }],
    [['turn', 'secret'], { kind: 'turn', request: { action: 'secret', print: false } }],
    [
      ['turn', 'secret', '--print-for-vercel'],
      { kind: 'turn', request: { action: 'secret', print: true } },
    ],
    [['turn', 'ddns', 'set'], { kind: 'turn', request: { action: 'ddns-set' } }],
    [
      ['turn', 'ddns', 'set', '--ip-service', 'https://ip.example.com/'],
      { kind: 'turn', request: { action: 'ddns-set', ipService: 'https://ip.example.com/' } },
    ],
  ])('reads %j', (argv, expected) => {
    expect(parseArgs(argv)).toEqual(expected)
  })

  it.each([
    [['bogus'], 'unknown command: bogus'],
    [['serve', 'x'], 'serve takes no arguments'],
    [['init', 'x'], 'init takes no arguments'],
    [['relay-secret', 'x'], 'relay-secret takes no arguments'],
    [['pair', 'x'], 'pair takes no arguments'],
    [['devices', 'x'], 'devices takes no arguments'],
    [['status', '-v'], 'status takes no arguments'],
    [['revoke'], 'revoke needs one device id'],
    [['revoke', 'a', 'b'], 'revoke needs one device id'],
    [['owner'], 'owner needs one device id'],
    [['owner', 'a', 'b'], 'owner needs one device id'],
    [['activity', '--device'], 'activity takes only --device <id>'],
    [['activity', '--all'], 'activity takes only --device <id>'],
    [['activity', '--device', 'a', 'b'], 'activity takes only --device <id>'],
    [['send'], 'send needs one file'],
    [['send', 'a', 'b'], 'send needs one file'],
    [['helper'], 'helper needs one of: install, uninstall, status, set-pin, clear-pin'],
    [['helper', 'reboot'], 'helper needs one of: install, uninstall, status, set-pin, clear-pin'],
    [
      ['helper', 'status', 'x'],
      'helper needs one of: install, uninstall, status, set-pin, clear-pin',
    ],
    ...[
      ['turn'],
      ['turn', 'reboot'],
      ['turn', 'install'],
      ['turn', 'install', '--name'],
      ['turn', 'install', '--name', 'a', '--name', 'b'],
      ['turn', 'install', '--bogus', 'x'],
      ['turn', 'install', 'turn.example.com'],
      ['turn', 'status', 'x'],
      ['turn', 'secret', '--print'],
      ['turn', 'secret', '--print-for-vercel', 'x'],
      ['turn', 'ddns'],
      ['turn', 'ddns', 'get'],
      ['turn', 'ddns', 'set', '--password', 'x'],
      ['turn', 'ddns', 'set', '--ip-service'],
    ].map((argv) => [argv, TURN_USAGE] as [string[], string]),
    [['send-text', 'hello'], 'send-text reads stdin; the only option is --secret'],
    [['send-text', '--secret', '--secret'], 'send-text reads stdin; the only option is --secret'],
  ])('refuses %j', (argv, message) => {
    expect(parseArgs(argv)).toEqual({ kind: 'error', message })
  })

  it('does not take a text argument, so text never lands in the process list', () => {
    expect(parseArgs(['send-text', 'password123']).kind).toBe('error')
  })
})

describe('askYesNo', () => {
  async function answer(reply: string | undefined): Promise<{ yes: boolean; shown: string }> {
    let shown = ''
    const yes = await askYesNo(
      { name: 'Pixel', code: '123456' },
      { write: (text) => (shown += text), readLine: async () => reply },
    )
    return { yes, shown }
  }

  it.each(['y', 'Y', 'yes', 'YES', ' y '])('accepts %j', async (reply) => {
    expect((await answer(reply)).yes).toBe(true)
  })

  it.each(['', 'n', 'N', 'no', 'maybe', 'yy', 'yes please'])('refuses %j', async (reply) => {
    expect((await answer(reply)).yes).toBe(false)
  })

  it('refuses at end of input', async () => {
    expect((await answer(undefined)).yes).toBe(false)
  })

  it('shows the phone name and the check code and defaults to no', async () => {
    const { shown } = await answer('n')
    expect(shown).toContain('Pixel')
    expect(shown).toContain('123456')
    expect(shown).toContain('[y/N]')
  })
})

type Setup = {
  stdin?: string
  result?: ControlResult
  failure?: unknown
  answer?: boolean
  outcome?: { ok: boolean; text: string }
  turn?: { ok: boolean; text: string; raw?: boolean }
}

function rig(setup: Setup = {}) {
  const out: string[] = []
  const err: string[] = []
  const requests: ControlRequest[] = []
  let served = 0
  const wrote: string[] = []
  const helped: string[] = []
  const turned: unknown[] = []
  const env = {
    out: (text: string) => out.push(text),
    err: (text: string) => err.push(text),
    cwd: '/home/me/work',
    readStdin: async () => setup.stdin ?? '',
    call: async (
      request: ControlRequest,
      io: { out(text: string): void; ask(info: { name: string; code: string }): Promise<boolean> },
    ) => {
      requests.push(request)
      if (setup.failure) throw setup.failure
      io.out('from the agent')
      if (request.cmd === 'pair') io.out(`asked: ${await io.ask({ name: 'P', code: '1' })}`)
      return setup.result ?? { ok: true }
    },
    ask: async () => setup.answer ?? false,
    serve: async () => {
      served += 1
    },
    init: async () => {
      if (setup.failure) throw setup.failure
      out.push('init ran')
    },
    relaySecret: async () => {
      if (setup.failure) throw setup.failure
      return 'the-secret'
    },
    write: (text: string) => wrote.push(text),
    helper: async (action: string) => {
      helped.push(action)
      return setup.outcome ?? { ok: true, text: `did ${action}` }
    },
    turn: async (request: { action: string }) => {
      turned.push(request)
      return setup.turn ?? { ok: true, text: `turned ${request.action}` }
    },
  }
  return { env, out, err, requests, wrote, helped, turned, served: () => served }
}

describe('runCli helper', () => {
  it('runs the action and prints the outcome', async () => {
    const r = rig()
    expect(await runCli(['helper', 'status'], r.env)).toBe(0)
    expect(r.helped).toEqual(['status'])
    expect(r.out).toEqual(['did status'])
  })

  it('warns about what the helper allows before it installs', async () => {
    const r = rig()
    expect(await runCli(['helper', 'install'], r.env)).toBe(0)
    expect(r.out[0]).toContain('UAC no longer protects you')
    expect(r.out[1]).toBe('did install')
  })

  it('prints a failure on stderr and exits 1', async () => {
    const r = rig({ outcome: { ok: false, text: 'no luck' } })
    expect(await runCli(['helper', 'set-pin'], r.env)).toBe(1)
    expect(r.err).toEqual(['no luck'])
  })

  it('does not contact the agent', async () => {
    const r = rig()
    await runCli(['helper', 'status'], r.env)
    expect(r.requests).toEqual([])
  })
})

describe('runCli turn', () => {
  it('runs the request and prints the outcome', async () => {
    const r = rig()
    expect(await runCli(['turn', 'status'], r.env)).toBe(0)
    expect(r.turned).toEqual([{ action: 'status' }])
    expect(r.out).toEqual(['turned status'])
    expect(r.requests).toEqual([])
  })

  it('says what the server opens before it installs', async () => {
    const r = rig()
    expect(await runCli(['turn', 'install', '--name', 'turn.example.com'], r.env)).toBe(0)
    expect(r.out[0]).toContain('3478 UDP and TCP, 443 TCP')
    expect(r.out[1]).toBe('turned install')
  })

  it('prints a failure on stderr and exits 1', async () => {
    const r = rig({ turn: { ok: false, text: 'no luck' } })
    expect(await runCli(['turn', 'test'], r.env)).toBe(1)
    expect(r.err).toEqual(['no luck'])
  })

  it('writes a raw outcome as it is, with no newline', async () => {
    const r = rig({ turn: { ok: true, text: 'the-secret', raw: true } })
    expect(await runCli(['turn', 'secret', '--print-for-vercel'], r.env)).toBe(0)
    expect(r.wrote).toEqual(['the-secret'])
    expect(r.out).toEqual([])
  })

  it('reports an error from the request and exits 1', async () => {
    const r = rig()
    r.env.turn = async () => {
      throw new Error('the Windows prompt was cancelled')
    }
    expect(await runCli(['turn', 'uninstall'], r.env)).toBe(1)
    expect(r.err).toEqual(['the Windows prompt was cancelled'])
  })
})

describe('runCli', () => {
  it('prints help and exits 0 without contacting the agent', async () => {
    const r = rig()
    expect(await runCli([], r.env)).toBe(0)
    expect(r.out.join('\n')).toBe(HELP)
    expect(r.requests).toEqual([])
    expect(r.served()).toBe(0)
  })

  it('prints usage on stderr and exits 2 for a bad command', async () => {
    const r = rig()
    expect(await runCli(['bogus'], r.env)).toBe(2)
    expect(r.err.join('\n')).toContain('unknown command: bogus')
    expect(r.err.join('\n')).toContain('usage: copypasta')
    expect(r.requests).toEqual([])
  })

  it('serves', async () => {
    const r = rig()
    expect(await runCli(['serve'], r.env)).toBe(0)
    expect(r.served()).toBe(1)
  })

  it('runs init without contacting the agent', async () => {
    const r = rig()
    expect(await runCli(['init'], r.env)).toBe(0)
    expect(r.out).toEqual(['init ran'])
    expect(r.requests).toEqual([])
  })

  it('prints the relay secret exactly, with no newline', async () => {
    const r = rig()
    expect(await runCli(['relay-secret'], r.env)).toBe(0)
    expect(r.wrote).toEqual(['the-secret'])
    expect(r.out).toEqual([])
    expect(r.requests).toEqual([])
  })

  it.each(['init', 'relay-secret'])(
    'reports a failed %s on stderr and exits 1',
    async (command) => {
      const r = rig({ failure: new Error('nope') })
      expect(await runCli([command], r.env)).toBe(1)
      expect(r.err).toEqual(['nope'])
      expect(r.wrote).toEqual([])
    },
  )

  it('forwards simple commands and prints the output and result text', async () => {
    const r = rig({ result: { ok: true, text: 'revoked abc' } })
    expect(await runCli(['revoke', 'abc'], r.env)).toBe(0)
    expect(r.requests).toEqual([{ cmd: 'revoke', id: 'abc' }])
    expect(r.out).toEqual(['from the agent', 'revoked abc'])
  })

  it('prints a failed result on stderr and exits 1', async () => {
    const r = rig({ result: { ok: false, text: 'no device with id zz' } })
    expect(await runCli(['revoke', 'zz'], r.env)).toBe(1)
    expect(r.err).toEqual(['no device with id zz'])
  })

  it('exits 1 without text when the result has none', async () => {
    const r = rig({ result: { ok: false } })
    expect(await runCli(['status'], r.env)).toBe(1)
    expect(r.err).toEqual([])
  })

  it('reports an agent that is not running', async () => {
    const r = rig({
      failure: new Error('the agent is not running; start it with: copypasta serve'),
    })
    expect(await runCli(['status'], r.env)).toBe(1)
    expect(r.err).toEqual(['the agent is not running; start it with: copypasta serve'])
  })

  it('reports a failure that is not an Error object', async () => {
    const r = rig({ failure: 'plain' })
    expect(await runCli(['status'], r.env)).toBe(1)
    expect(r.err).toEqual(['failed'])
  })

  it('resolves a relative file path against the working directory', async () => {
    const r = rig()
    await runCli(['send', '../a b.txt'], r.env)
    expect(r.requests).toEqual([{ cmd: 'send-file', path: '/home/me/a b.txt' }])
  })

  it('sends stdin as text exactly, with the secret flag', async () => {
    const text = '  pass \u{1f600} "word"\r\n\n'
    const r = rig({ stdin: text })
    await runCli(['send-text', '--secret'], r.env)
    expect(r.requests).toEqual([{ cmd: 'send-text', text, secret: true }])
    const plain = rig({ stdin: '' })
    await runCli(['send-text'], plain.env)
    expect(plain.requests).toEqual([{ cmd: 'send-text', text: '', secret: false }])
  })

  it.each([true, false])('asks the owner during pairing and passes %s on', async (yes) => {
    const r = rig({ answer: yes })
    await runCli(['pair'], r.env)
    expect(r.out).toContain(`asked: ${yes}`)
  })
})
