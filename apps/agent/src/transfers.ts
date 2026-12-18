import {
  ACTIONS,
  type AgentMessage,
  type FileChunk,
  type FileMessage,
  type FileOffer,
  FileSender,
  type FileSource,
} from '@copy-pasta/protocol'
import { sizeText } from './activity.ts'
import type { Inbox, Incoming } from './inbox.ts'
import { errorCode, type Logger } from './log.ts'
import type { openSource } from './outbox.ts'

const MAX_TRANSFERS = 3

export type SendResult = { ok: true } | { ok: false; reason: string }

export type SendState = 'waiting' | 'sending'

export type SendJob = {
  name: string
  done: Promise<SendResult>
  cancel(): Promise<void>
  watch(listener: (state: SendState) => void): void
}

export type Transfers = {
  handle(message: FileMessage): Promise<void>
  send(path: string): Promise<SendJob>
  adopt(held: Held): Promise<void>
  active(): number
  end(): Promise<Held[]>
}

type TransferDeps = {
  inbox: Inbox
  openSource: typeof openSource
  post(message: AgentMessage | FileChunk): Promise<void>
  log: Logger
  // The activity log gets the size of a finished transfer and nothing else about the file.
  audit(action: string, detail: string): void
}

type InJob = { kind: 'in'; incoming: Incoming; size: number }
type OutJob = {
  kind: 'out'
  sender: FileSender
  source: FileSource
  close(): Promise<void>
  unchanged(): Promise<boolean>
  settle(result: SendResult): void
  listeners: ((state: SendState) => void)[]
  failed: boolean
  cancel(): Promise<void>
  fail(reason: string): Promise<void>
}

export type Held = Pick<OutJob, 'cancel' | 'fail' | 'unchanged'>

export function createTransfers({
  inbox,
  openSource: open,
  post,
  log,
  audit,
}: TransferDeps): Transfers {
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
        audit(ACTIONS.fileReceived, sizeText(job.size))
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
    job.failed = true
    job.settle(result)
    await job.close()
  }

  async function settleOut(id: string, job: OutJob, messages: FileMessage[]): Promise<void> {
    await postAll(messages)
    const { status, reason } = job.sender
    if (status === 'done') {
      audit(ACTIONS.fileSent, sizeText(job.source.size))
      await finishOut(id, job, { ok: true })
    } else if (status === 'cancelled' || status === 'failed') {
      await finishOut(id, job, { ok: false, reason: `${reason}` })
    }
  }

  async function cancelOut(job: OutJob): Promise<void> {
    await postAll(job.sender.cancel('cancelled'))
    if (jobs.get(job.source.id) === job) {
      await finishOut(job.source.id, job, { ok: false, reason: 'cancelled' })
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
    const job: InJob = { kind: 'in', incoming, size: message.size }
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
      const { source, close, unchanged } = await open(path)
      const { promise, resolve } = Promise.withResolvers<SendResult>()
      const job: OutJob = {
        kind: 'out',
        sender: new FileSender(source),
        source,
        close,
        unchanged,
        settle: resolve,
        listeners: [],
        failed: false,
        cancel: () => cancelOut(job),
        async fail(reason) {
          job.failed = true
          resolve({ ok: false, reason })
          await close()
        },
      }
      jobs.set(source.id, job)
      await post(job.sender.offer())
      return {
        name: source.name,
        done: promise,
        cancel: () => job.cancel(),
        watch: (listener) => job.listeners.push(listener),
      }
    },
    async adopt(held) {
      const job = held as OutJob
      if (job.failed) return
      if (jobs.size >= MAX_TRANSFERS) return job.fail('busy')
      job.sender = new FileSender(job.source)
      job.cancel = () => cancelOut(job)
      jobs.set(job.source.id, job)
      for (const listener of job.listeners) listener('sending')
      await post(job.sender.offer())
    },
    async end() {
      const ending = [...jobs.values()]
      jobs.clear()
      const held: OutJob[] = []
      for (const job of ending) {
        if (job.kind === 'in') {
          await job.incoming.release()
        } else {
          job.sender.cancel('closed')
          for (const listener of job.listeners) listener('waiting')
          held.push(job)
        }
      }
      return held
    },
  }
}
