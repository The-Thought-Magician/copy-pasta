import { chmod, rm } from 'node:fs/promises'
import { connect, createServer, type Server, type Socket } from 'node:net'
import { isAbsolute } from 'node:path'
import { describeAction, MAX_DETAIL_TEXT, PUSH_KINDS } from '@copy-pasta/protocol'
import { z } from 'zod'
import type { Agent } from './agent.ts'
import { MAX_MATCH_TEXT } from './hooks.ts'
import { errorCode, type Logger } from './log.ts'

const MAX_LINE = 1024 * 1024

export type ControlAgent = Pick<
  Agent,
  | 'status'
  | 'devices'
  | 'revoke'
  | 'setOwner'
  | 'activity'
  | 'sendText'
  | 'sendFile'
  | 'pair'
  | 'notify'
  | 'ask'
>

// Where a hook runs: a pane of the copypasta tmux socket, or a terminal id.
const terminalRef = z.union([
  z.strictObject({ pane: z.string().regex(/^%\d{1,9}$/) }),
  z.strictObject({ id: z.string().min(1).max(64) }),
])
export const MAX_ASK_SECONDS = 3600

const requestSchema = z.discriminatedUnion('cmd', [
  z.strictObject({ cmd: z.literal('status') }),
  z.strictObject({ cmd: z.literal('devices') }),
  z.strictObject({ cmd: z.literal('pair') }),
  z.strictObject({ cmd: z.literal('revoke'), id: z.string().min(1).max(64) }),
  z.strictObject({ cmd: z.literal('owner'), id: z.string().min(1).max(64) }),
  z.strictObject({ cmd: z.literal('activity'), device: z.string().min(1).max(64).optional() }),
  z.strictObject({
    cmd: z.literal('notify'),
    kind: z.enum(PUSH_KINDS),
    terminal: terminalRef.optional(),
  }),
  z.strictObject({
    cmd: z.literal('ask'),
    tool: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/),
    detail: z.string().max(MAX_DETAIL_TEXT),
    seconds: z.number().int().min(1).max(MAX_ASK_SECONDS),
    terminal: terminalRef.optional(),
    // Where Claude Code runs and which of its sessions asks; the whole command or path, for the rules.
    cwd: z.string().max(1000).optional(),
    session: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
    command: z.string().max(MAX_MATCH_TEXT).optional(),
    path: z.string().max(MAX_MATCH_TEXT).optional(),
  }),
  z.strictObject({ cmd: z.literal('send-text'), text: z.string(), secret: z.boolean() }),
  z.strictObject({
    cmd: z.literal('send-file'),
    path: z.string().min(1).refine(isAbsolute),
  }),
])
export type ControlRequest = z.infer<typeof requestSchema>

const answerSchema = z.strictObject({ t: z.literal('answer'), yes: z.boolean() })

const replySchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('out'), text: z.string() }),
  z.object({ t: z.literal('ask'), name: z.string(), code: z.string() }),
  z.object({ t: z.literal('end'), ok: z.boolean(), text: z.string().optional() }),
])

export type ControlResult = { ok: boolean; text?: string | undefined }

type ControlDeps = {
  agent: ControlAgent
  qr(text: string): string
  log: Logger
}

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

// UTC, as the log keeps it.
function stamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
}

async function probe(path: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = connect(path)
    socket.once('connect', () => {
      socket.destroy()
      reject(new Error('the agent is already running'))
    })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') resolve()
      else if (error.code === 'ECONNREFUSED') rm(path, { force: true }).then(resolve, reject)
      else reject(error)
    })
  })
}

// macOS allows 103 bytes in a socket path, Linux 107.
const MAX_SOCKET_PATH = 103

export async function listenControl(
  path: string,
  deps: ControlDeps,
): Promise<{ server: Server; close(): Promise<void> }> {
  const { agent, qr, log } = deps
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH) {
    throw new Error('the control socket path is too long; use a shorter home folder')
  }
  const sockets = new Set<Socket>()

  function onConnection(socket: Socket): void {
    sockets.add(socket)
    let buffer = ''
    let busy = false
    let gone = false
    let pending: ((yes: boolean) => void) | undefined
    const onGone: (() => void)[] = []

    const send = (message: z.infer<typeof replySchema>) => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`)
    }
    const out = (text: string) => send({ t: 'out', text })
    const watch = (fn: () => void) => {
      if (gone) fn()
      else onGone.push(fn)
    }
    const confirm = (info: { name: string; code: string }) =>
      new Promise<boolean>((resolve) => {
        pending = resolve
        send({ t: 'ask', ...info })
      })

    async function run(request: ControlRequest): Promise<ControlResult> {
      switch (request.cmd) {
        case 'status': {
          const s = agent.status()
          out(`phones connected: ${s.sessions}`)
          out(`unlocked: ${s.unlocked}`)
          out(`terminals: ${s.terminals}`)
          for (const note of s.notes ?? []) out(note)
          return { ok: true }
        }
        case 'devices': {
          const list = agent.devices()
          if (list.length === 0) out('no devices are paired')
          for (const d of list) {
            const state = !d.connected ? 'offline' : d.unlocked ? 'unlocked' : 'locked'
            out(`${d.id}  ${d.name}  ${day(d.addedAt)}  ${state}${d.owner ? '  owner' : ''}`)
          }
          return { ok: true }
        }
        case 'revoke':
          return (await agent.revoke(request.id))
            ? { ok: true, text: `revoked ${request.id}` }
            : { ok: false, text: `no device with id ${request.id}` }
        case 'owner':
          return (await agent.setOwner(request.id))
            ? { ok: true, text: `${request.id} is now the owner` }
            : { ok: false, text: `no device with id ${request.id}` }
        case 'activity': {
          const entries = agent.activity(request.device)
          if (entries.length === 0) out('nothing has been logged yet')
          for (const entry of entries) {
            out(`${stamp(entry.at)}  ${entry.name}  ${describeAction(entry.action, entry.detail)}`)
          }
          return { ok: true }
        }
        case 'notify': {
          const sent = await agent.notify(request.kind, request.terminal)
          return { ok: true, text: `sent to ${sent} ${sent === 1 ? 'device' : 'devices'}` }
        }
        case 'ask': {
          const job = await agent.ask({
            tool: request.tool,
            detail: request.detail,
            waitMs: request.seconds * 1000,
            ...(request.terminal ? { ref: request.terminal } : {}),
            ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
            ...(request.session === undefined ? {} : { session: request.session }),
            ...(request.command === undefined ? {} : { command: request.command }),
            ...(request.path === undefined ? {} : { path: request.path }),
          })
          // The hook was killed or gave up: stop asking the phones.
          watch(() => job.cancel())
          return { ok: true, text: await job.answer }
        }
        case 'send-text': {
          const device = await agent.sendText(request.text, request.secret)
          return { ok: true, text: `sent to ${device}` }
        }
        case 'send-file': {
          const job = await agent.sendFile(request.path)
          watch(() => void job.cancel())
          out(`sending ${job.name} to ${job.device}`)
          job.watch((state) =>
            out(
              state === 'waiting'
                ? 'the phone disconnected; waiting up to 10 minutes for it to come back and unlock'
                : 'the phone is back; sending again',
            ),
          )
          const result = await job.done
          return result.ok
            ? { ok: true, text: `sent ${job.name} to ${job.device}` }
            : { ok: false, text: `not sent: ${result.reason}` }
        }
        case 'pair': {
          const job = await agent.pair({
            show(offer) {
              out(qr(offer.url))
              out(`paste this code into the app: ${offer.code}`)
              out(`the offer works once, for 5 minutes`)
            },
            confirm,
          })
          watch(() => job.cancel())
          const result = await job.result
          return result.ok
            ? { ok: true, text: `paired ${result.name} (${result.deviceId})` }
            : { ok: false, text: `not paired: ${result.reason}` }
        }
      }
    }

    async function start(request: ControlRequest): Promise<void> {
      let result: ControlResult
      try {
        result = await run(request)
      } catch (error) {
        result = { ok: false, text: error instanceof Error ? error.message : 'failed' }
      }
      send({ t: 'end', ...result })
      socket.end()
    }

    function onLine(line: string): void {
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        value = undefined
      }
      const answer = answerSchema.safeParse(value)
      if (answer.success) {
        pending?.(answer.data.yes)
        pending = undefined
        return
      }
      if (busy) return
      const request = requestSchema.safeParse(value)
      busy = true
      if (!request.success) {
        log('control.rejected')
        send({ t: 'end', ok: false, text: 'unknown request' })
        socket.end()
        return
      }
      void start(request.data)
    }

    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      buffer += chunk
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        onLine(line)
      }
      if (buffer.length > MAX_LINE) socket.destroy()
    })
    socket.on('error', (error) => log('control.error', { code: errorCode(error) }))
    socket.on('close', () => {
      gone = true
      sockets.delete(socket)
      pending?.(false)
      for (const fn of onGone) fn()
    })
  }

  await probe(path)
  const server = createServer(onConnection)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, resolve)
  })
  await chmod(path, 0o600)
  return {
    server,
    async close() {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(path, { force: true })
    },
  }
}

export type ControlIo = {
  out(text: string): void
  ask(info: { name: string; code: string }): Promise<boolean>
}

export function callControl(
  path: string,
  request: ControlRequest,
  io: ControlIo,
): Promise<ControlResult> {
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    let buffer = ''
    let finished = false
    socket.setEncoding('utf8')
    socket.once('connect', () => socket.write(`${JSON.stringify(request)}\n`))
    socket.on('error', (error: NodeJS.ErrnoException) => {
      reject(
        error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
          ? new Error('the agent is not running; start it with: copypasta serve')
          : error,
      )
    })
    socket.on('close', () => {
      if (!finished) reject(new Error('the agent closed the connection'))
    })
    socket.on('data', (chunk: string) => {
      buffer += chunk
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        let value: unknown
        try {
          value = JSON.parse(line)
        } catch {
          continue
        }
        const reply = replySchema.safeParse(value)
        if (!reply.success) continue
        const message = reply.data
        if (message.t === 'out') {
          io.out(message.text)
        } else if (message.t === 'ask') {
          io.ask({ name: message.name, code: message.code }).then((yes) =>
            socket.write(`${JSON.stringify({ t: 'answer', yes })}\n`),
          )
        } else {
          finished = true
          resolve(
            message.text === undefined
              ? { ok: message.ok }
              : { ok: message.ok, text: message.text },
          )
          socket.end()
        }
      }
    })
  })
}
