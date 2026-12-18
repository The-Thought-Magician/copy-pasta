import { MAX_DETAIL_TEXT } from '@copy-pasta/protocol'
import { z } from 'zod'
import type { AskResult } from './asks.ts'

export const DEFAULT_ASK_SECONDS = 120
// Claude Code gives up on a hook after this many seconds, a little after the answer is no longer waited for.
const HOOK_TIMEOUT_MARGIN = 30

const COPYPASTA_SOCKET = 'copypasta'

// `--terminal` takes a terminal id or a tmux pane such as `%3`. A pane means something only on the copypasta socket,
// which `$TMUX` names (`/tmp/tmux-1000/copypasta,4242,0`): a pane of the user's own tmux is somebody else's.
export function terminalRef(
  value: string | undefined,
  tmux: string | undefined,
): { pane: string } | { id: string } | undefined {
  if (!value) return undefined
  if (!/^%\d{1,9}$/.test(value)) return { id: value }
  const socket = (tmux ?? '').split(',')[0]?.split('/').at(-1)
  return socket === COPYPASTA_SOCKET ? { pane: value } : undefined
}

const inputSchema = z.looseObject({
  tool_name: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/),
  tool_input: z.unknown().optional(),
  cwd: z.string().max(1000).optional().catch(undefined),
  session_id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional()
    .catch(undefined),
})

// The most of a command or path that a rule is judged on. A longer one is asked about, never matched.
export const MAX_MATCH_TEXT = 20_000

export type AskInput = {
  tool: string
  // For the app: a command, or a file path and then the input as JSON.
  detail: string
  cwd?: string
  session?: string
  // For the rules: the whole command or the path, as Claude Code gave them.
  command?: string
  path?: string
}

const field = (input: unknown, name: string): string | undefined => {
  if (typeof input !== 'object' || input === null || !(name in input)) return undefined
  const value = (input as Record<string, unknown>)[name]
  return typeof value === 'string' && value.length <= MAX_MATCH_TEXT ? value : undefined
}

// What the hook was given on standard input, cut down to the tool name and a text for the app. Anything odd gives a
// plain "Tool" so that the question is still asked.
export function readAskInput(text: string): AskInput {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { tool: 'Tool', detail: '' }
  }
  const parsed = inputSchema.safeParse(value)
  if (!parsed.success) return { tool: 'Tool', detail: '' }
  const input = parsed.data.tool_input
  const command = field(input, 'command')
  const path = field(input, 'file_path') ?? field(input, 'notebook_path') ?? field(input, 'path')
  const json = JSON.stringify(input) ?? ''
  const detail = command ?? (path === undefined ? json : `${path}\n${json}`)
  const { cwd, session_id: session } = parsed.data
  return {
    tool: parsed.data.tool_name,
    detail: detail.slice(0, MAX_DETAIL_TEXT),
    ...(cwd === undefined ? {} : { cwd }),
    ...(session === undefined ? {} : { session }),
    ...(command === undefined ? {} : { command }),
    ...(path === undefined ? {} : { path }),
  }
}

// Claude Code reads this from standard output. Nothing at all means no decision: its own prompt appears.
export function decisionJson(answer: AskResult): string | undefined {
  if (answer === 'none') return undefined
  const decision =
    answer === 'allow'
      ? { behavior: 'allow' }
      : { behavior: 'deny', message: 'Denied from the phone' }
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } })
}

// The hooks for ~/.claude/settings.json. `copypasta hooks print` prints them; nothing writes the file.
export function hooksJson(seconds = DEFAULT_ASK_SECONDS): string {
  const terminal = '--terminal "$TMUX_PANE"'
  const command = (command: string, timeout?: number) => ({
    type: 'command',
    command,
    ...(timeout === undefined ? {} : { timeout }),
  })
  return JSON.stringify(
    {
      hooks: {
        Notification: [
          {
            matcher: 'permission_prompt',
            hooks: [command(`copypasta notify needs ${terminal}`)],
          },
          { matcher: 'idle_prompt', hooks: [command(`copypasta notify needs ${terminal}`)] },
        ],
        Stop: [{ hooks: [command(`copypasta notify done ${terminal}`)] }],
        PermissionRequest: [
          {
            hooks: [
              command(`copypasta ask ${terminal} --wait ${seconds}`, seconds + HOOK_TIMEOUT_MARGIN),
            ],
          },
        ],
      },
    },
    null,
    2,
  )
}
