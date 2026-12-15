import { type ChildProcess, spawn } from 'node:child_process'

export type Proc = {
  child: ChildProcess
  pid: number
  output(): string
  exited: Promise<number | null>
}

const live = new Set<Proc>()

export function launch(
  file: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; cwd?: string; ipc?: boolean } = {},
): Proc {
  const child = spawn(file, args, {
    env: options.env ?? process.env,
    cwd: options.cwd,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe', ...(options.ipc ? (['ipc'] as const) : [])],
  })
  if (!child.pid) throw new Error(`could not start ${file}`)
  let text = ''
  const keep = (chunk: Buffer) => {
    text = (text + chunk.toString('utf8')).slice(-40_000)
  }
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  child.stdin?.on('error', () => undefined)
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code))
    child.once('error', () => resolve(null))
  })
  const proc: Proc = { child, pid: child.pid, output: () => text, exited }
  live.add(proc)
  void exited.then(() => live.delete(proc))
  return proc
}

export async function stop(proc: Proc): Promise<void> {
  if (!live.has(proc)) return
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    try {
      process.kill(-proc.pid, signal)
    } catch {
      return
    }
    const done = await Promise.race([proc.exited, new Promise((r) => setTimeout(r, 4000, 'late'))])
    if (done !== 'late') return
  }
}

export async function stopAll(): Promise<void> {
  await Promise.all([...live].map(stop))
}

export async function waitForOutput(
  proc: Proc,
  pattern: RegExp,
  ms: number,
): Promise<RegExpMatchArray> {
  const end = Date.now() + ms
  for (;;) {
    const match = proc.output().match(pattern)
    if (match) return match
    if (!live.has(proc))
      throw new Error(`process ${proc.pid} ended before ${pattern}:\n${proc.output()}`)
    if (Date.now() > end) throw new Error(`timed out waiting for ${pattern}:\n${proc.output()}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

export async function runToEnd(
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; input?: string; ms?: number },
): Promise<{ code: number | null; out: string }> {
  const proc = launch(file, args, { env: options.env })
  proc.child.stdin?.end(options.input)
  const result = await Promise.race([
    proc.exited,
    new Promise((r) => setTimeout(r, options.ms ?? 30_000, 'late')),
  ])
  if (result === 'late') {
    await stop(proc)
    throw new Error(`${file} ${args.join(' ')} did not end:\n${proc.output()}`)
  }
  return { code: result as number | null, out: proc.output() }
}
