import type { AgentMessage } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { FakeTerminals } from '../test/fakes.ts'
import { createTermControl } from './termctl.ts'
import { TermError } from './terminals.ts'

const ID = 'AAAAAAAAAAAAAAAAAAAAAA'
const OTHER = 'BBBBBBBBBBBBBBBBBBBBBB'

function setup() {
  const terminals = new FakeTerminals()
  const sent: AgentMessage[] = []
  const state = { allowed: true }
  const audited: string[] = []
  const control = createTermControl({
    terminals,
    allowed: () => state.allowed,
    owner: 'dev-1',
    audit: (action, detail) => audited.push(detail === undefined ? action : `${action} ${detail}`),
    post: async (message) => {
      sent.push(message)
    },
  })
  return { terminals, sent, control, state, audited }
}

describe('activity', () => {
  it('records which device opened a terminal, and the shell', async () => {
    const { terminals, control, audited } = setup()
    await control.handle({ t: 'term.open', re: 'r1', shell: 'powershell', cols: 80, rows: 24 })
    expect(terminals.openers.get(ID)).toBe('dev-1')
    expect(audited).toEqual(['terminal.opened powershell'])
  })

  it('records a terminal that is closed, and nothing when closing fails', async () => {
    const { terminals, control, audited } = setup()
    await control.handle({ t: 'term.open', re: 'r1', shell: 'zsh', cols: 80, rows: 24 })
    audited.length = 0
    terminals.failure = new TermError('failed', 'x')
    await control.handle({ t: 'term.kill', id: ID })
    expect(audited).toEqual([])
    terminals.failure = undefined
    await control.handle({ t: 'term.kill', id: ID })
    expect(audited).toEqual(['terminal.closed'])
  })
})

describe('term.open', () => {
  it('opens, attaches and answers with the new id', async () => {
    const { terminals, sent, control } = setup()
    await control.handle({ t: 'term.open', re: 'r1', shell: 'zsh', cols: 100, rows: 30 })
    expect(terminals.calls).toEqual(['open zsh 100x30'])
    expect(sent).toEqual([{ t: 'term.opened', re: 'r1', id: ID }])
  })

  it('turns terminal output and exit into messages for the phone', async () => {
    const { terminals, sent, control } = setup()
    await control.handle({ t: 'term.open', re: 'r1', shell: 'zsh', cols: 80, rows: 24 })
    sent.length = 0
    await terminals.sinks[0]?.output(ID, 'hello\r\n')
    terminals.sinks[0]?.closed(ID, true)
    expect(sent).toEqual([
      { t: 'term.output', id: ID, data: 'hello\r\n' },
      { t: 'term.exit', id: ID },
    ])
  })

  it('says nothing more when the client closes but the terminal lives on', async () => {
    const { terminals, sent, control } = setup()
    await control.handle({ t: 'term.open', re: 'r1', shell: 'zsh', cols: 80, rows: 24 })
    sent.length = 0
    terminals.sinks[0]?.closed(ID, false)
    expect(sent).toEqual([])
    await control.handle({ t: 'term.input', id: ID, data: 'x' })
    expect(sent).toEqual([
      { t: 'error', code: 'not_attached', message: 'terminal is not attached' },
    ])
  })

  it('answers a refused open with the error code and the request id', async () => {
    const { terminals, sent, control } = setup()
    terminals.failure = new TermError('too_many', 'too many terminals')
    await control.handle({ t: 'term.open', re: 'r9', shell: 'powershell', cols: 80, rows: 24 })
    expect(sent).toEqual([
      { t: 'error', code: 'too_many', message: 'too many terminals', re: 'r9' },
    ])
  })

  it('passes errors that are not terminal errors on to the caller', async () => {
    const { terminals, control } = setup()
    terminals.failure = new Error('boom')
    await expect(
      control.handle({ t: 'term.open', re: 'r1', shell: 'zsh', cols: 80, rows: 24 }),
    ).rejects.toThrow('boom')
  })
})

describe('term.attach', () => {
  it('attaches and acknowledges', async () => {
    const { terminals, sent, control } = setup()
    await control.handle({ t: 'term.attach', re: 'r2', id: ID, cols: 90, rows: 40 })
    expect(terminals.calls).toEqual([`attach ${ID} 90x40`])
    expect(sent).toEqual([{ t: 'ok', re: 'r2' }])
  })

  it('replaces an earlier attachment of the same terminal', async () => {
    const { terminals, control } = setup()
    await control.handle({ t: 'term.attach', re: 'r2', id: ID, cols: 90, rows: 40 })
    await control.handle({ t: 'term.attach', re: 'r3', id: ID, cols: 50, rows: 20 })
    expect(terminals.attachments.map((a) => a.detaches)).toEqual([1, 0])
  })

  it('answers an unknown terminal with an error', async () => {
    const { terminals, sent, control } = setup()
    terminals.failure = new TermError('unknown', 'unknown terminal')
    await control.handle({ t: 'term.attach', re: 'r2', id: OTHER, cols: 90, rows: 40 })
    expect(sent).toEqual([{ t: 'error', code: 'unknown', message: 'unknown terminal', re: 'r2' }])
  })
})

describe('input, resize and detach', () => {
  async function attached() {
    const env = setup()
    await env.control.handle({ t: 'term.attach', re: 'r', id: ID, cols: 80, rows: 24 })
    env.sent.length = 0
    return { ...env, attachment: env.terminals.attachments[0] }
  }

  it('writes input to the terminal', async () => {
    const { control, attachment, sent } = await attached()
    await control.handle({ t: 'term.input', id: ID, data: 'ls -l\r' })
    expect(attachment?.written).toEqual(['ls -l\r'])
    expect(sent).toEqual([])
  })

  it('resizes the terminal', async () => {
    const { control, attachment } = await attached()
    await control.handle({ t: 'term.resize', id: ID, cols: 60, rows: 20 })
    expect(attachment?.resizes).toEqual([[60, 20]])
  })

  it('refuses input and resize for a terminal this phone has not attached', async () => {
    const { control, sent, attachment } = await attached()
    await control.handle({ t: 'term.input', id: OTHER, data: 'x' })
    await control.handle({ t: 'term.resize', id: OTHER, cols: 60, rows: 20 })
    expect(sent.map((m) => (m.t === 'error' ? m.code : m.t))).toEqual([
      'not_attached',
      'not_attached',
    ])
    expect(attachment?.written).toEqual([])
  })

  it('detaches and then refuses input', async () => {
    const { control, sent, attachment } = await attached()
    await control.handle({ t: 'term.detach', id: ID })
    await control.handle({ t: 'term.detach', id: OTHER })
    expect(attachment?.detaches).toBe(1)
    await control.handle({ t: 'term.input', id: ID, data: 'x' })
    expect(sent).toEqual([
      { t: 'error', code: 'not_attached', message: 'terminal is not attached' },
    ])
  })

  it('detachAll detaches every terminal and forgets them', async () => {
    const { terminals, control, sent } = await attached()
    await control.handle({ t: 'term.attach', re: 'r', id: OTHER, cols: 80, rows: 24 })
    control.detachAll()
    expect(terminals.attachments.map((a) => a.detaches)).toEqual([1, 1])
    sent.length = 0
    await control.handle({ t: 'term.input', id: ID, data: 'x' })
    expect(sent).toHaveLength(1)
  })
})

describe('term.typed', () => {
  it('logs how many characters a saved command typed, and nothing else', async () => {
    const { control, sent, audited } = setup()
    await control.handle({ t: 'term.typed', id: ID, length: 12 })
    expect(audited).toEqual(['text.typed 12 characters'])
    expect(sent).toEqual([])
  })
})

describe('term.kill', () => {
  it('detaches locally and kills the session', async () => {
    const { terminals, control, sent } = setup()
    await control.handle({ t: 'term.attach', re: 'r', id: ID, cols: 80, rows: 24 })
    await control.handle({ t: 'term.kill', id: ID })
    expect(terminals.calls).toEqual([`attach ${ID} 80x24`, `kill ${ID}`])
    expect(terminals.attachments[0]?.detaches).toBe(1)
    expect(sent).toEqual([{ t: 'ok', re: 'r' }])
  })

  it('kills a terminal this phone never attached', async () => {
    const { terminals, control } = setup()
    await control.handle({ t: 'term.kill', id: OTHER })
    expect(terminals.calls).toEqual([`kill ${OTHER}`])
  })

  it('answers an error without a request id when the kill fails', async () => {
    const { terminals, control, sent } = setup()
    terminals.failure = new TermError('failed', 'tmux could not end the terminal')
    await control.handle({ t: 'term.kill', id: ID })
    expect(sent).toEqual([
      { t: 'error', code: 'failed', message: 'tmux could not end the terminal' },
    ])
  })
})

describe('a session that locks while tmux is busy', () => {
  function held(terminals: FakeTerminals): () => void {
    let release: () => void = () => undefined
    terminals.gate = new Promise<void>((resolve) => (release = resolve))
    return release
  }

  it('detaches a terminal that was opened after the window ended', async () => {
    const { terminals, sent, control, state } = setup()
    const release = held(terminals)
    const pending = control.handle({ t: 'term.open', re: 'r1', shell: 'zsh', cols: 80, rows: 24 })
    state.allowed = false
    release()
    await pending
    expect(terminals.attachments[0]?.detaches).toBe(1)
    expect(sent).toEqual([
      { t: 'error', code: 'locked', message: 'locked while opening', re: 'r1' },
    ])
    control.detachAll()
    expect(terminals.attachments[0]?.detaches).toBe(1)
  })

  it('detaches a terminal that was attached after the window ended', async () => {
    const { terminals, sent, control, state } = setup()
    const release = held(terminals)
    const pending = control.handle({ t: 'term.attach', re: 'r2', id: ID, cols: 80, rows: 24 })
    state.allowed = false
    release()
    await pending
    expect(terminals.attachments[0]?.detaches).toBe(1)
    expect(sent).toEqual([
      { t: 'error', code: 'locked', message: 'locked while opening', re: 'r2' },
    ])
  })

  it('keeps a terminal opened while the session is still allowed', async () => {
    const { terminals, sent, control } = setup()
    const release = held(terminals)
    const pending = control.handle({ t: 'term.open', re: 'r1', shell: 'zsh', cols: 80, rows: 24 })
    release()
    await pending
    expect(terminals.attachments[0]?.detaches).toBe(0)
    expect(sent).toEqual([{ t: 'term.opened', re: 'r1', id: ID }])
  })
})

describe('term.read and term.line', () => {
  it('answers term.read with the text of the terminal', async () => {
    const { terminals, sent, control } = setup()
    await control.handle({ t: 'term.read', re: 'r1', id: ID })
    expect(terminals.calls).toEqual([`read ${ID}`])
    expect(sent).toEqual([{ t: 'term.text', re: 'r1', text: 'one\ntwo' }])
  })

  it('answers term.line with the line that covers the row', async () => {
    const { terminals, sent, control } = setup()
    await control.handle({ t: 'term.line', re: 'r2', id: ID, row: 7 })
    expect(terminals.calls).toEqual([`line ${ID} 7`])
    expect(sent).toEqual([{ t: 'term.text', re: 'r2', text: 'a whole line' }])
  })

  it('does not need the terminal to be attached', async () => {
    const { sent, control } = setup()
    await control.handle({ t: 'term.read', re: 'r1', id: OTHER })
    expect(sent).toHaveLength(1)
  })

  it('answers a failure with its code and the request id', async () => {
    const { terminals, sent, control } = setup()
    terminals.failure = new TermError('unsupported', 'select the text instead')
    await control.handle({ t: 'term.line', re: 'r3', id: ID, row: 0 })
    terminals.failure = new TermError('unknown', 'unknown terminal')
    await control.handle({ t: 'term.read', re: 'r4', id: ID })
    expect(sent).toEqual([
      { t: 'error', code: 'unsupported', message: 'select the text instead', re: 'r3' },
      { t: 'error', code: 'unknown', message: 'unknown terminal', re: 'r4' },
    ])
  })
})
