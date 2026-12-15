import {
  type AgentMessage,
  type FileChunk,
  type FileMessage,
  type FileOffer,
  FileSender,
} from '@copy-pasta/protocol'
import type { Inbox, Incoming } from './inbox.ts'
import { errorCode, type Logger } from './log.ts'
import type { openSource } from './outbox.ts'

const MAX_TRANSFERS = 3

export type SendResult = { ok: true } | { ok: false; reason: string }

export type SendJob = { name: string; done: Promise<SendResult>; cancel(): Promise<void> }

export type Transfers = {
  handle(message: FileMessage): Promise<void>
  send(path: string): Promise<SendJob>
  active(): number
  end(): Promise<void>
}

type TransferDeps = {
  inbox: Inbox
  openSource: typeof openSource
  post(message: AgentMessage | FileChunk): Promise<void>
  log: Logger
}

type InJob = { kind: 'in'; incoming: Incoming }
type OutJob = {
  kind: 'out'
  sender: FileSender
  close(): Promise<void>
  settle(result: SendResult): void
}

export function createTransfers({ inbox, openSource: open, post, log }: TransferDeps): Transfers {
  const jobs = new Map<string, InJob | OutJob>()

  async function postAll(messages: FileMessage[]): Promise<void> {
    for (const message of messages) await post(message)
  }

  const cancelWith = (id: string, reason: string) => post({ t: 'file.cancel', id, reason })

  async function settleIn(id: string, job: InJob, messages: FileMessage[]): Promise<void> {
    const { incoming } = job
    let out = messages
    if (out.some((message) => message.t === 'file.done')) {
      try {
        await incoming.finish()
        log('file.received')
      } catch (error) {
        log('file.finish_failed', { code: errorCode(error) })
        out = [
          ...out.filter((message) => message.t !== 'file.done'),
          { t: 'file.cancel', id, reason: 'io' },
        ]
        await incoming.discard()
      }
    } else if (incoming.receiver.status !== 'receiving') {
      await incoming.discard()
    }
    if (incoming.receiver.status !== 'receiving') jobs.delete(id)
    await postAll(out)
  }

  async function finishOut(id: string, job: OutJob, result: SendResult): Promise<void> {
    jobs.delete(id)
    job.settle(result)
    await job.close()
  }

  async function settleOut(id: string, job: OutJob, messages: FileMessage[]): Promise<void> {
    await postAll(messages)
    const { status, reason } = job.sender
    if (status === 'done') await finishOut(id, job, { ok: true })
    else if (status === 'cancelled' || status === 'failed') {
      await finishOut(id, job, { ok: false, reason: `${reason}` })
    }
  }

  async function offer(message: FileOffer): Promise<void> {
    if (jobs.size >= MAX_TRANSFERS || jobs.has(message.id)) {
      await cancelWith(message.id, 'busy')
      return
    }
    let incoming: Incoming
    try {
      incoming = await inbox.open(message)
    } catch (error) {
      log('file.open_failed', { code: errorCode(error) })
      await cancelWith(message.id, 'io')
      return
    }
    const job: InJob = { kind: 'in', incoming }
    jobs.set(message.id, job)
    await settleIn(message.id, job, await incoming.receiver.handle(message))
  }

  return {
    active: () => jobs.size,
    async handle(message) {
      if (message.t === 'file.offer') return offer(message)
      const job = jobs.get(message.id)
      if (message.t === 'file.chunk') {
        if (job?.kind !== 'in') return cancelWith(message.id, 'unknown')
        return settleIn(message.id, job, await job.incoming.receiver.handle(message))
      }
      if (job?.kind === 'in' && message.t === 'file.cancel') {
        return settleIn(message.id, job, await job.incoming.receiver.handle(message))
      }
      if (job?.kind === 'out') {
        return settleOut(message.id, job, await job.sender.handle(message))
      }
    },
    async send(path) {
      if (jobs.size >= MAX_TRANSFERS) throw new Error('too many transfers in progress')
      const { source, close } = await open(path)
      const sender = new FileSender(source)
      const { promise, resolve } = Promise.withResolvers<SendResult>()
      const job: OutJob = { kind: 'out', sender, close, settle: resolve }
      jobs.set(source.id, job)
      await post(sender.offer())
      return {
        name: source.name,
        done: promise,
        async cancel() {
          await postAll(sender.cancel('cancelled'))
          if (jobs.get(source.id) === job) {
            await finishOut(source.id, job, { ok: false, reason: 'cancelled' })
          }
        },
      }
    },
    async end() {
      const ending = [...jobs.values()]
      jobs.clear()
      for (const job of ending) {
        if (job.kind === 'in') await job.incoming.release()
        else {
          job.sender.cancel('closed')
          job.settle({ ok: false, reason: 'disconnected' })
          await job.close()
        }
      }
    },
  }
}
