import { z } from 'zod'
import { POWERSHELL } from './clipboard.ts'
import { fitsMessage } from './fits.ts'
import { errorCode, type Logger } from './log.ts'
import type { Run, RunOptions } from './run.ts'
import { captured, lineAt, newestText, TEXT_LINES } from './termtext.ts'
import type { Timers } from './timers.ts'

export type Shell = 'zsh' | 'powershell'

export const MAX_TERMINALS = 8
export const OUTPUT_BUDGET = 48 * 1024
const BATCH_MS = 30
const HIGH_WATER = 512 * 1024
const LOW_WATER = 128 * 1024
// How far back a tap looks for the start of a line, and the most output that can bring.
const LINE_HISTORY = 5000
const LINE_OUTPUT = 8 * 1024 * 1024

export type PtyLike = {
  onData(listener: (data: string) => void): unknown
  onExit(listener: () => void): unknown
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
  pause(): void
  resume(): void
}

export type SpawnPty = (
  file: string,
  args: string[],
  options: {
    name: string
    cols: number
    rows: number
    cwd: string
    env: Record<string, string>
  },
) => PtyLike

export type TermSink = {
  output(id: string, data: string): Promise<void>
  closed(id: string, gone: boolean): void
}

export type Attachment = {
  write(data: string): void
  resize(cols: number, rows: number): void
  detach(): void
}

export type ShellCommand = { argv: string[]; cwd: string }

type TermErrorCode = 'too_many' | 'unknown' | 'failed' | 'unsupported' | 'too_large'

export class TermError extends Error {
  code: TermErrorCode

  constructor(code: TermErrorCode, message: string) {
    super(message)
    this.name = 'TermError'
    this.code = code
  }
}

export type Terminals = {
  load(): Promise<void>
  list(): { id: string; shell: Shell }[]
  // The device that opened each terminal, kept in tmux so that it survives a restart. Terminals from before this record have none.
  owners(): { id: string; owner: string | undefined }[]
  open(
    shell: Shell,
    cols: number,
    rows: number,
    sink: TermSink,
    owner?: string,
  ): Promise<{ id: string; attachment: Attachment }>
  attach(id: string, cols: number, rows: number, sink: TermSink): Promise<Attachment>
  // The newest lines of the terminal, wrapped lines joined into one.
  read(id: string): Promise<string>
  // The whole line that covers a row of the screen as the phone sees it, scrolled or not.
  line(id: string, row: number): Promise<string>
  kill(id: string): Promise<void>
  // The terminal that a tmux pane of this socket (`%3`) belongs to, or undefined.
  paneSession(pane: string): Promise<string | undefined>
}

type TerminalDeps = {
  run: Run
  spawnPty: SpawnPty
  timers: Timers
  newId(): string
  log: Logger
  onChange(): void
  confPath: string
  home: string
  env: NodeJS.ProcessEnv
  socket?: string
  commands?: Partial<Record<Shell, ShellCommand>>
}

function jsonSize(character: string): number {
  if (character.length === 2) return 4
  const code = character.charCodeAt(0)
  if (code < 0x20) return [8, 9, 10, 12, 13].includes(code) ? 2 : 6
  if (code === 0x22 || code === 0x5c) return 2
  if (code < 0x80) return 1
  if (code < 0x800) return 2
  return code >= 0xd800 && code <= 0xdfff ? 6 : 3
}

export function splitOutput(data: string, budget: number): string[] {
  const pieces: string[] = []
  let piece = ''
  let used = 0
  for (const character of data) {
    const size = jsonSize(character)
    if (piece !== '' && used + size > budget) {
      pieces.push(piece)
      piece = ''
      used = 0
    }
    piece += character
    used += size
  }
  return piece === '' ? pieces : [...pieces, piece]
}

const sessionLine = z.tuple([
  z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  z.enum(['zsh', 'powershell']),
  z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional()
    .catch(undefined),
])

export function defaultCommands(home: string): Record<Shell, ShellCommand> {
  return {
    zsh: { argv: ['zsh', '-l'], cwd: home },
    powershell: { argv: [POWERSHELL, '-NoLogo'], cwd: '/mnt/c' },
  }
}

export function createTerminals(deps: TerminalDeps): Terminals {
  const { run, spawnPty, timers, newId, log, onChange, confPath, home } = deps
  const socket = deps.socket ?? 'copypasta'
  const commands = deps.commands ?? defaultCommands(home)
  const env = Object.fromEntries(
    Object.entries(deps.env).filter(
      (entry): entry is [string, string] => entry[0] !== 'TMUX' && typeof entry[1] === 'string',
    ),
  )
  const known = new Map<string, Shell>()
  const openedBy = new Map<string, string>()
  let creating = 0

  const tmux = (args: string[], options: RunOptions = {}) =>
    run('tmux', ['-L', socket, '-f', confPath, ...args], {
      env,
      cwd: home,
      timeoutMs: 10_000,
      ...options,
    })

  async function listSessions(): Promise<Map<string, { shell: Shell; owner?: string }>> {
    const result = await tmux([
      'list-sessions',
      '-F',
      '#{session_name}\t#{@cp_shell}\t#{@cp_owner}',
    ])
    const sessions = new Map<string, { shell: Shell; owner?: string }>()
    if (result.code !== 0) {
      if (
        /no server running|No such file or directory|server exited unexpectedly/.test(result.stderr)
      )
        return sessions
      throw new Error('tmux failed')
    }
    for (const line of result.stdout.split('\n')) {
      const parsed = sessionLine.safeParse(line.split('\t'))
      if (parsed.success) {
        const [id, shell, owner] = parsed.data
        sessions.set(id, owner === undefined ? { shell } : { shell, owner })
      }
    }
    return sessions
  }

  async function refresh(): Promise<void> {
    const listed = await listSessions()
    let changed = false
    for (const id of known.keys()) {
      if (!listed.has(id)) {
        known.delete(id)
        openedBy.delete(id)
        changed = true
      }
    }
    if (changed) onChange()
  }

  function attachTo(
    id: string,
    shell: Shell,
    cols: number,
    rows: number,
    sink: TermSink,
  ): Attachment {
    const pty = spawnPty('tmux', ['-L', socket, 'attach-session', '-t', `=${id}`], {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: commands[shell]?.cwd ?? home,
      env: { ...env, TERM: 'xterm-256color' },
    })
    let pending = ''
    let cancelFlush: (() => void) | undefined
    let outstanding = 0
    let paused = false
    let detached = false

    function flush(): void {
      cancelFlush?.()
      cancelFlush = undefined
      const text = pending
      pending = ''
      for (const piece of splitOutput(text, OUTPUT_BUDGET)) {
        sink
          .output(id, piece)
          .catch(() => undefined)
          .then(() => {
            outstanding -= piece.length
            if (paused && outstanding <= LOW_WATER) {
              paused = false
              pty.resume()
            }
          })
      }
    }

    async function afterExit(): Promise<void> {
      let gone = false
      try {
        await refresh()
        gone = !known.has(id)
      } catch (error) {
        log('term.refresh_failed', { code: errorCode(error) })
      }
      sink.closed(id, gone)
    }

    pty.onData((data) => {
      if (detached) return
      pending += data
      outstanding += data.length
      if (outstanding > HIGH_WATER && !paused) {
        paused = true
        pty.pause()
      }
      cancelFlush ??= timers.after(BATCH_MS, flush)
    })
    pty.onExit(() => {
      if (detached) return
      detached = true
      flush()
      afterExit()
    })

    return {
      write(data) {
        if (!detached) pty.write(data)
      },
      resize(newCols, newRows) {
        if (!detached) pty.resize(newCols, newRows)
      },
      detach() {
        if (detached) return
        detached = true
        paused = false
        cancelFlush?.()
        pending = ''
        pty.kill()
      },
    }
  }

  function shellOf(id: string): Shell {
    const shell = known.get(id)
    if (!shell) throw new TermError('unknown', 'unknown terminal')
    return shell
  }

  return {
    async load() {
      known.clear()
      openedBy.clear()
      for (const [id, { shell, owner }] of await listSessions()) {
        known.set(id, shell)
        if (owner !== undefined) openedBy.set(id, owner)
      }
    },
    list: () => [...known].map(([id, shell]) => ({ id, shell })),
    owners: () => [...known.keys()].map((id) => ({ id, owner: openedBy.get(id) })),
    async open(shell, cols, rows, sink, owner) {
      if (known.size + creating >= MAX_TERMINALS) {
        throw new TermError('too_many', 'too many terminals')
      }
      const command = commands[shell]
      if (!command) throw new TermError('failed', 'that shell is not available on this laptop')
      const { argv, cwd } = command
      const id = newId()
      creating += 1
      try {
        const result = await tmux([
          'new-session',
          '-d',
          '-s',
          id,
          '-x',
          String(cols),
          '-y',
          String(rows),
          '-c',
          cwd,
          ...argv,
          ';',
          'set-option',
          '-t',
          `=${id}:`,
          '@cp_shell',
          shell,
          ...(owner === undefined ? [] : [';', 'set-option', '-t', `=${id}:`, '@cp_owner', owner]),
        ])
        if (result.code !== 0) throw new TermError('failed', 'tmux could not start the terminal')
        known.set(id, shell)
        if (owner !== undefined) openedBy.set(id, owner)
      } finally {
        creating -= 1
      }
      onChange()
      return { id, attachment: attachTo(id, shell, cols, rows, sink) }
    },
    async attach(id, cols, rows, sink) {
      return attachTo(id, shellOf(id), cols, rows, sink)
    },
    async read(id) {
      shellOf(id)
      const result = await tmux([
        'capture-pane',
        '-p',
        '-J',
        '-t',
        `=${id}:`,
        '-S',
        String(1 - TEXT_LINES),
      ])
      if (result.code !== 0) throw new TermError('failed', 'tmux could not read the terminal')
      const text = newestText(captured(result.stdout))
      if (text === undefined)
        throw new TermError('too_large', 'the last line is larger than 64 KiB')
      return text
    },
    async line(id, row) {
      shellOf(id)
      const target = `=${id}:`
      const mark = `cp-mark-${newId()}`
      // One tmux call, so the screen cannot move between the position and the two captures.
      const result = await tmux(
        [
          'display-message',
          '-p',
          '-t',
          target,
          '#{scroll_position}|#{pane_height}|#{alternate_on}',
          ';',
          'display-message',
          '-p',
          '-t',
          target,
          mark,
          ';',
          'capture-pane',
          '-p',
          '-J',
          '-t',
          target,
          '-S',
          String(-LINE_HISTORY),
          ';',
          'display-message',
          '-p',
          '-t',
          target,
          mark,
          ';',
          'capture-pane',
          '-p',
          '-N',
          '-t',
          target,
          '-S',
          String(-LINE_HISTORY),
        ],
        { maxOutput: LINE_OUTPUT },
      )
      const parts = result.stdout.split(`${mark}\n`)
      const head = /^(\d*)\|(\d+)\|([01])\n$/.exec(parts[0] as string)
      if (result.code !== 0 || parts.length !== 3 || !head) {
        throw new TermError('failed', 'tmux could not read the terminal')
      }
      if (head[3] === '1') {
        throw new TermError(
          'unsupported',
          'a full-screen program is showing; select the text instead',
        )
      }
      const rows = captured(parts[2] as string)
      const height = Number(head[2])
      const index = rows.length - height + row - Number(head[1])
      if (row >= height || index < 0)
        throw new TermError('failed', 'that line is not on the screen')
      const line =
        lineAt(captured(parts[1] as string), rows, index) ?? (rows[index] as string).trimEnd()
      if (!fitsMessage(line)) throw new TermError('too_large', 'the line is larger than 64 KiB')
      return line
    },
    async paneSession(pane) {
      if (!/^%\d{1,9}$/.test(pane)) return undefined
      const result = await tmux(['display-message', '-p', '-t', pane, '#{session_name}'])
      const id = result.stdout.trim()
      return result.code === 0 && known.has(id) ? id : undefined
    },
    async kill(id) {
      shellOf(id)
      const result = await tmux(['kill-session', '-t', `=${id}`])
      if (result.code !== 0) throw new TermError('failed', 'tmux could not end the terminal')
      known.delete(id)
      openedBy.delete(id)
      onChange()
    },
  }
}
