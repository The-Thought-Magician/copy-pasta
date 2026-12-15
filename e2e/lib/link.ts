import { join } from 'node:path'
import { launch, type Proc } from './procs.ts'
import { repo, type Stack } from './stack.ts'
import { until } from './util.ts'

type Event = { event: string; [key: string]: unknown }
type Reply = { id: number; ok: boolean; value?: unknown; error?: string }

export type Link = {
  proc: Proc
  ask<T>(op: string, args?: object): Promise<T>
  event(name: string, ms?: number): Promise<Event>
}

export async function startBAgent(stack: Stack, downloads: string): Promise<Link> {
  const proc = launch('node', [join(repo, 'e2e', 'b-agent.ts')], {
    env: { ...stack.env, DOWNLOADS: downloads },
    cwd: stack.home,
    ipc: true,
  })
  const events: Event[] = []
  const waiting = new Map<number, (reply: Reply) => void>()
  let next = 0
  proc.child.on('message', (message: Event | Reply) => {
    if ('event' in message) events.push(message)
    else waiting.get(message.id)?.(message)
  })
  const link: Link = {
    proc,
    ask<T>(op: string, args: object = {}) {
      next += 1
      const id = next
      return new Promise<T>((resolve, reject) => {
        waiting.set(id, (reply) =>
          reply.ok ? resolve(reply.value as T) : reject(new Error(reply.error)),
        )
        proc.child.send({ id, op, ...args })
      })
    },
    event: (name, ms = 30_000) =>
      until(`agent event ${name}\n${proc.output()}`, ms, () => {
        const at = events.findIndex((entry) => entry.event === name)
        return at >= 0 ? events.splice(at, 1)[0] : undefined
      }),
  }
  await link.event('ready', 20_000)
  return link
}
