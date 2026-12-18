import { resolve } from 'node:path'
import { PUSH_KINDS, type PushKind } from '@copy-pasta/protocol'
import type { AskResult } from './asks.ts'
import type { ControlIo, ControlRequest, ControlResult } from './control.ts'
import { MAX_ASK_SECONDS } from './control.ts'
import { HELPER_ACTIONS, type HelperAction, type HelperOutcome, WARNING } from './helperctl.ts'
import { DEFAULT_ASK_SECONDS, decisionJson, hooksJson, readAskInput, terminalRef } from './hooks.ts'
import { NOTICE, type TurnOutcome, type TurnRequest } from './turnctl.ts'

export const HELP = [
  'usage: copypasta <command>',
  '',
  'commands:',
  '  init               write ~/.config/copy-pasta/config.json (asks for the web address and Redis URL)',
  '  relay-secret       print the relay secret, for piping into `vercel env add`; never to a terminal',
  '  serve              run the agent in the foreground',
  '  pair               pair a new phone (the agent must be running)',
  '  devices            list paired phones',
  '  revoke <id>        forget a phone and end its session at once',
  '  owner <id>         make a phone the owner, the one that may disconnect and remove others',
  '  activity           show what the phones did, oldest first, times in UTC',
  '                     --device <id>  only that phone',
  '  send <file>        send a file to the unlocked phone',
  '  send-text          send standard input as text to the unlocked phone',
  '                     --secret  mark it as a password',
  '  status             show phones, unlock state and terminals',
  '  notify <kind>      push to the phones that turned notifications on: needs, done or command',
  '                     --terminal <id or pane>  the terminal it is about, such as "$TMUX_PANE"',
  '  ask                a Claude Code PermissionRequest hook: asks the phones, prints the decision',
  '                     --terminal <id or pane>  --wait <seconds>',
  '  hooks print        print the Claude Code hooks for ~/.claude/settings.json; it writes nothing',
  '  helper <action>    the optional Windows helper: install, uninstall, status, set-pin, clear-pin',
  '  turn <action>      your own TURN server at home: install --name <host> [--relay-ports a-b] [--domain d],',
  '                     uninstall, status, test, secret [--print-for-vercel], ddns set [--ip-service <https url>]',
  '  help               show this text',
].join('\n')

export type Parsed =
  | { kind: 'help' }
  | { kind: 'serve' }
  | { kind: 'init' }
  | { kind: 'relay-secret' }
  | { kind: 'request'; request: ControlRequest }
  | { kind: 'send'; path: string }
  | { kind: 'send-text'; secret: boolean }
  | { kind: 'helper'; action: HelperAction }
  | { kind: 'notify'; push: PushKind; terminal: string | undefined }
  | { kind: 'ask'; terminal: string | undefined; seconds: number }
  | { kind: 'hooks' }
  | { kind: 'turn'; request: TurnRequest }
  | { kind: 'error'; message: string }

const fail = (message: string): Parsed => ({ kind: 'error', message })

// `--name value` pairs and nothing else, each at most once; undefined for anything else.
function parseFlags(
  args: readonly string[],
  names: readonly string[],
): Record<string, string> | undefined {
  const found: Record<string, string> = {}
  for (let at = 0; at < args.length; at += 2) {
    const name = args[at] as string
    const value = args[at + 1]
    if (!names.includes(name) || value === undefined || name in found) return undefined
    found[name] = value
  }
  return found
}

export function parseArgs(argv: readonly string[]): Parsed {
  const [command, ...rest] = argv
  const bare = (parsed: Parsed): Parsed =>
    rest.length === 0 ? parsed : fail(`${command} takes no arguments`)
  switch (command) {
    case undefined:
    case '--help':
    case '-h':
    case 'help':
      return { kind: 'help' }
    case 'serve':
    case 'init':
    case 'relay-secret':
      return bare({ kind: command })
    case 'pair':
    case 'devices':
    case 'status':
      return bare({ kind: 'request', request: { cmd: command } })
    case 'revoke': {
      const [id] = rest
      return id !== undefined && rest.length === 1
        ? { kind: 'request', request: { cmd: 'revoke', id } }
        : fail('revoke needs one device id')
    }
    case 'owner': {
      const [id] = rest
      return id !== undefined && rest.length === 1
        ? { kind: 'request', request: { cmd: 'owner', id } }
        : fail('owner needs one device id')
    }
    case 'activity': {
      if (rest.length === 0) return { kind: 'request', request: { cmd: 'activity' } }
      const [flag, device] = rest
      return flag === '--device' && device !== undefined && rest.length === 2
        ? { kind: 'request', request: { cmd: 'activity', device } }
        : fail('activity takes only --device <id>')
    }
    case 'send': {
      const [path] = rest
      return path !== undefined && rest.length === 1
        ? { kind: 'send', path }
        : fail('send needs one file')
    }
    case 'send-text':
      if (rest.length === 0) return { kind: 'send-text', secret: false }
      return rest.length === 1 && rest[0] === '--secret'
        ? { kind: 'send-text', secret: true }
        : fail('send-text reads stdin; the only option is --secret')
    case 'notify': {
      const [name, ...flags] = rest
      const push = PUSH_KINDS.find((kind) => kind === name)
      const options = parseFlags(flags, ['--terminal'])
      return push && options
        ? { kind: 'notify', push, terminal: options['--terminal'] }
        : fail(`notify needs one of: ${PUSH_KINDS.join(', ')}, and may take --terminal <id>`)
    }
    case 'ask': {
      const options = parseFlags(rest, ['--terminal', '--wait'])
      const seconds =
        options?.['--wait'] === undefined ? DEFAULT_ASK_SECONDS : Number(options['--wait'])
      return options && Number.isInteger(seconds) && seconds >= 1 && seconds <= MAX_ASK_SECONDS
        ? { kind: 'ask', terminal: options['--terminal'], seconds }
        : fail(`ask takes --terminal <id> and --wait <1 to ${MAX_ASK_SECONDS} seconds>`)
    }
    case 'hooks':
      return rest.length === 1 && rest[0] === 'print'
        ? { kind: 'hooks' }
        : fail('hooks needs: print')
    case 'helper': {
      const action = HELPER_ACTIONS.find((name) => name === rest[0])
      return action && rest.length === 1
        ? { kind: 'helper', action }
        : fail(`helper needs one of: ${HELPER_ACTIONS.join(', ')}`)
    }
    case 'turn':
      return parseTurn(rest)
    default:
      return fail(`unknown command: ${command}`)
  }
}

const TURN_USAGE =
  'turn needs one of: install --name <host> [--relay-ports a-b] [--domain d], uninstall, status, test, secret [--print-for-vercel], ddns set [--ip-service <https url>]'

// Flags with one value each, in any order; anything else is an error.
function flagValues(
  args: readonly string[],
  allowed: readonly string[],
): Map<string, string> | undefined {
  const found = new Map<string, string>()
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i], args[i + 1]]
    if (flag === undefined || value === undefined || !allowed.includes(flag) || found.has(flag)) {
      return undefined
    }
    found.set(flag, value)
  }
  return found
}

function parseTurn(args: readonly string[]): Parsed {
  const [action, ...rest] = args
  const bare = (request: TurnRequest): Parsed =>
    rest.length === 0 ? { kind: 'turn', request } : fail(TURN_USAGE)
  switch (action) {
    case 'install': {
      const flags = flagValues(rest, ['--name', '--relay-ports', '--domain'])
      const name = flags?.get('--name')
      return flags && name !== undefined
        ? {
            kind: 'turn',
            request: {
              action: 'install',
              name,
              relayPorts: flags.get('--relay-ports'),
              domain: flags.get('--domain'),
            },
          }
        : fail(TURN_USAGE)
    }
    case 'uninstall':
    case 'status':
    case 'test':
      return bare({ action })
    case 'secret':
      if (rest.length === 0) return bare({ action: 'secret', print: false })
      return rest.length === 1 && rest[0] === '--print-for-vercel'
        ? { kind: 'turn', request: { action: 'secret', print: true } }
        : fail(TURN_USAGE)
    case 'ddns': {
      const flags = rest[0] === 'set' ? flagValues(rest.slice(1), ['--ip-service']) : undefined
      return flags
        ? { kind: 'turn', request: { action: 'ddns-set', ipService: flags.get('--ip-service') } }
        : fail(TURN_USAGE)
    }
    default:
      return fail(TURN_USAGE)
  }
}

export async function askYesNo(
  info: { name: string; code: string },
  io: { write(text: string): void; readLine(): Promise<string | undefined> },
): Promise<boolean> {
  io.write(`phone "${info.name}" shows check code ${info.code}. Pair it? [y/N] `)
  const reply = (await io.readLine())?.trim().toLowerCase()
  return reply === 'y' || reply === 'yes'
}

export type CliEnv = {
  out(text: string): void
  err(text: string): void
  cwd: string
  readStdin(): Promise<string>
  // `$TMUX`, which tells whether this runs inside a copy-pasta terminal, and whether standard input is a terminal.
  tmux?: string | undefined
  stdinIsTty?: boolean
  call(request: ControlRequest, io: ControlIo): Promise<ControlResult>
  ask(info: { name: string; code: string }): Promise<boolean>
  serve(): Promise<void>
  init(): Promise<void>
  relaySecret(): Promise<string>
  helper(action: HelperAction): Promise<HelperOutcome>
  turn(request: TurnRequest): Promise<TurnOutcome>
  write(text: string): void
}

export async function runCli(argv: readonly string[], env: CliEnv): Promise<number> {
  const parsed = parseArgs(argv)
  if (parsed.kind === 'help') {
    env.out(HELP)
    return 0
  }
  if (parsed.kind === 'error') {
    env.err(`${parsed.message}\n${HELP}`)
    return 2
  }
  if (parsed.kind === 'serve') {
    await env.serve()
    return 0
  }
  try {
    if (parsed.kind === 'init') {
      await env.init()
      return 0
    }
    if (parsed.kind === 'relay-secret') {
      env.write(await env.relaySecret())
      return 0
    }
    if (parsed.kind === 'helper') {
      if (parsed.action === 'install') env.out(WARNING)
      const outcome = await env.helper(parsed.action)
      ;(outcome.ok ? env.out : env.err)(outcome.text)
      return outcome.ok ? 0 : 1
    }
    if (parsed.kind === 'hooks') {
      env.out(hooksJson())
      return 0
    }
    if (parsed.kind === 'ask') return await runAsk(parsed, env)
    if (parsed.kind === 'turn') {
      if (parsed.request.action === 'install') env.out(NOTICE)
      const outcome = await env.turn(parsed.request)
      if (outcome.raw) env.write(outcome.text)
      else (outcome.ok ? env.out : env.err)(outcome.text)
      return outcome.ok ? 0 : 1
    }
    const request: ControlRequest =
      parsed.kind === 'send'
        ? { cmd: 'send-file', path: resolve(env.cwd, parsed.path) }
        : parsed.kind === 'send-text'
          ? { cmd: 'send-text', text: await env.readStdin(), secret: parsed.secret }
          : parsed.kind === 'notify'
            ? { cmd: 'notify', kind: parsed.push, ...refOf(parsed.terminal, env.tmux) }
            : parsed.request
    const result = await env.call(request, { out: env.out, ask: env.ask })
    if (result.text !== undefined) (result.ok ? env.out : env.err)(result.text)
    return result.ok || parsed.kind === 'notify' ? 0 : 1
  } catch (error) {
    env.err(error instanceof Error ? error.message : 'failed')
    // A hook that fails shows "hook failed" after every reply, so notify says why on stderr and exits 0.
    return parsed.kind === 'notify' ? 0 : 1
  }
}

function refOf(terminal: string | undefined, tmux: string | undefined) {
  const ref = terminalRef(terminal, tmux)
  return ref ? { terminal: ref } : {}
}

// A hook must never hold Claude Code up for long or break it: whatever goes wrong, say nothing on standard output and
// exit 0, and Claude Code shows its own prompt.
async function runAsk(parsed: Extract<Parsed, { kind: 'ask' }>, env: CliEnv): Promise<number> {
  const input =
    env.stdinIsTty === true ? { tool: 'Tool', detail: '' } : readAskInput(await env.readStdin())
  try {
    const result = await env.call(
      {
        cmd: 'ask',
        tool: input.tool,
        detail: input.detail,
        ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
        ...(input.session === undefined ? {} : { session: input.session }),
        ...(input.command === undefined ? {} : { command: input.command }),
        ...(input.path === undefined ? {} : { path: input.path }),
        seconds: parsed.seconds,
        ...refOf(parsed.terminal, env.tmux),
      },
      { out: env.out, ask: env.ask },
    )
    const decision = result.ok ? decisionJson(answerOf(result.text)) : undefined
    if (decision) env.out(decision)
    else if (!result.ok && result.text) env.err(result.text)
  } catch (error) {
    env.err(error instanceof Error ? error.message : 'failed')
  }
  return 0
}

function answerOf(text: string | undefined): AskResult {
  return text === 'allow' || text === 'deny' ? text : 'none'
}
