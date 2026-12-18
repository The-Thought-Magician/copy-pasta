import { spawn } from 'node:child_process'

export type RunOptions = {
  input?: string | undefined
  cwd?: string | undefined
  env?: NodeJS.ProcessEnv | undefined
  timeoutMs?: number | undefined
  // For programs such as wl-copy and xclip that leave a child holding their output: drop the output and stop at exit.
  quiet?: boolean | undefined
  // Output past this many bytes is dropped. The default is 1 MiB.
  maxOutput?: number | undefined
  // Keep each output byte as one character (latin1), so that a picture survives: Buffer.from(stdout, 'latin1').
  binary?: boolean | undefined
}
export type RunResult = { code: number; stdout: string; stderr: string }
export type Run = (
  file: string,
  args: readonly string[],
  options?: RunOptions,
) => Promise<RunResult>

const MAX_OUTPUT = 1024 * 1024
const DEFAULT_TIMEOUT = 30_000

function collector(
  limit: number,
  encoding: BufferEncoding,
): { push(chunk: Buffer): void; text(): string } {
  const chunks: Buffer[] = []
  let size = 0
  return {
    push(chunk) {
      const room = limit - size
      if (room <= 0) return
      const part = chunk.subarray(0, room)
      chunks.push(part)
      size += part.length
    },
    text: () => Buffer.concat(chunks).toString(encoding),
  }
}

export const run: Run = (file, args, options = {}) =>
  new Promise((resolve, reject) => {
    const output = options.quiet ? 'ignore' : 'pipe'
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['pipe', output, output],
    })
    const encoding = options.binary ? 'latin1' : 'utf8'
    const out = collector(options.maxOutput ?? MAX_OUTPUT, encoding)
    const err = collector(options.maxOutput ?? MAX_OUTPUT, 'utf8')
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('process timed out'))
    }, options.timeoutMs ?? DEFAULT_TIMEOUT)
    child.stdout?.on('data', out.push)
    child.stderr?.on('data', err.push)
    child.stdin?.on('error', () => undefined)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on(options.quiet ? 'exit' : 'close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout: out.text(), stderr: err.text() })
    })
    child.stdin?.end(options.input)
  })
