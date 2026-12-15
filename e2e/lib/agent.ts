import { hostname } from 'node:os'
import { join } from 'node:path'
import { launch, type Proc, runToEnd, stop, waitForOutput } from './procs.ts'
import { repo, type Stack } from './stack.ts'

const MAIN = join(repo, 'apps', 'agent', 'src', 'main.ts')

export const host = hostname()

export async function startAgent(stack: Stack): Promise<Proc> {
  const agent = launch('node', [MAIN, 'serve'], { env: stack.env, cwd: stack.home })
  await waitForOutput(agent, /agent\.started/, 20_000)
  return agent
}

export function copypasta(stack: Stack, args: string[]) {
  return runToEnd('node', [MAIN, ...args], { env: stack.env, ms: 30_000 })
}

export type PairCli = {
  code: string
  proc: Proc
  /** The check code the laptop shows, once the phone has sent its request. */
  prompt(): Promise<string>
  answer(yes: boolean): Promise<{ out: string }>
  cancel(): Promise<void>
}

export async function startPair(stack: Stack): Promise<PairCli> {
  const proc = launch('node', [MAIN, 'pair'], { env: stack.env, cwd: stack.home })
  const [, code] = await waitForOutput(proc, /paste this code into the app: (\S+)/, 20_000)
  return {
    code: code ?? '',
    proc,
    async prompt() {
      const [, shown] = await waitForOutput(
        proc,
        /shows check code (\d{6})\. Pair it\? \[y\/N\] /,
        30_000,
      )
      return shown ?? ''
    },
    async answer(yes) {
      proc.child.stdin?.end(yes ? 'y\n' : 'n\n')
      await proc.exited
      return { out: proc.output() }
    },
    cancel: () => stop(proc),
  }
}
