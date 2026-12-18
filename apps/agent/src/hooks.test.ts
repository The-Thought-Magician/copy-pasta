import { describe, expect, it } from 'vitest'
import { decisionJson, hooksJson, readAskInput, terminalRef } from './hooks.ts'

describe('terminalRef', () => {
  it('takes a pane only on the copypasta socket', () => {
    expect(terminalRef('%3', '/tmp/tmux-1000/copypasta,4242,0')).toEqual({ pane: '%3' })
    expect(terminalRef('%3', '/tmp/tmux-1000/default,4242,0')).toBeUndefined()
    expect(terminalRef('%3', undefined)).toBeUndefined()
  })

  it('takes a terminal id as it is, and nothing as nothing', () => {
    expect(terminalRef('AAAAAAAAAAAAAAAAAAAAAA', undefined)).toEqual({
      id: 'AAAAAAAAAAAAAAAAAAAAAA',
    })
    expect(terminalRef('', '/tmp/tmux-1000/copypasta,1,0')).toBeUndefined()
    expect(terminalRef(undefined, undefined)).toBeUndefined()
  })
})

describe('readAskInput', () => {
  it('reads the tool name and the command', () => {
    expect(
      readAskInput(
        JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'rm -rf x' }, cwd: '/x' }),
      ),
    ).toEqual({ tool: 'Bash', detail: 'rm -rf x' })
  })

  it('shows the input of other tools as JSON, cut at 2000 characters', () => {
    const input = readAskInput(
      JSON.stringify({
        tool_name: 'Edit',
        tool_input: { file_path: '/a', text: 'x'.repeat(5000) },
      }),
    )
    expect(input.tool).toBe('Edit')
    expect(input.detail.startsWith('{"file_path":"/a"')).toBe(true)
    expect(input.detail).toHaveLength(2000)
  })

  it('has an empty detail for a tool with no input, and for a string input', () => {
    expect(readAskInput('{"tool_name":"mcp__a__b"}')).toEqual({ tool: 'mcp__a__b', detail: '' })
    expect(readAskInput('{"tool_name":"X","tool_input":"hi"}')).toEqual({
      tool: 'X',
      detail: '"hi"',
    })
  })

  it('falls back to Tool for anything odd', () => {
    for (const text of ['', 'nope', '[]', '{"tool_name":"a b"}', '{"tool_name":5}']) {
      expect(readAskInput(text)).toEqual({ tool: 'Tool', detail: '' })
    }
  })
})

describe('decisionJson', () => {
  it('prints the PermissionRequest decisions', () => {
    expect(JSON.parse(decisionJson('allow') as string)).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    })
    expect(JSON.parse(decisionJson('deny') as string)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'deny', message: 'Denied from the phone' },
      },
    })
  })

  it('prints nothing when nobody answered', () => {
    expect(decisionJson('none')).toBeUndefined()
  })
})

describe('hooksJson', () => {
  it('is the settings.json hooks for needs, done and approval', () => {
    expect(JSON.parse(hooksJson())).toEqual({
      hooks: {
        Notification: [
          {
            matcher: 'permission_prompt',
            hooks: [{ type: 'command', command: 'copypasta notify needs --terminal "$TMUX_PANE"' }],
          },
          {
            matcher: 'idle_prompt',
            hooks: [{ type: 'command', command: 'copypasta notify needs --terminal "$TMUX_PANE"' }],
          },
        ],
        Stop: [
          {
            hooks: [{ type: 'command', command: 'copypasta notify done --terminal "$TMUX_PANE"' }],
          },
        ],
        PermissionRequest: [
          {
            hooks: [
              {
                type: 'command',
                command: 'copypasta ask --terminal "$TMUX_PANE" --wait 120',
                timeout: 150,
              },
            ],
          },
        ],
      },
    })
  })

  it('moves the hook timeout with the wait', () => {
    const ask = JSON.parse(hooksJson(300)).hooks.PermissionRequest[0].hooks[0]
    expect(ask).toMatchObject({ command: expect.stringContaining('--wait 300'), timeout: 330 })
  })
})
