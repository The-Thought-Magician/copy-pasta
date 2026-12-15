import { describe, expect, it } from 'vitest'
import { run } from './run.ts'

const node = process.execPath

describe('run', () => {
  it('returns the output and exit code', async () => {
    const result = await run(node, [
      '-e',
      'console.log("out"); console.error("err"); process.exit(3)',
    ])
    expect(result).toEqual({ code: 3, stdout: 'out\n', stderr: 'err\n' })
  })

  it('passes stdin without a shell', async () => {
    const script = 'process.stdin.pipe(process.stdout)'
    const text = 'a "quoted" $HOME `x` \r\n  padded  \u{1f600}'
    expect((await run(node, ['-e', script], { input: text })).stdout).toBe(text)
  })

  it('closes stdin when there is no input', async () => {
    const script = 'process.stdin.on("end", () => console.log("closed")).resume()'
    expect((await run(node, ['-e', script])).stdout).toBe('closed\n')
  })

  it('does not interpret arguments', async () => {
    const result = await run(node, ['-p', 'process.argv[1]', '$(echo hi); ls'])
    expect(result.stdout).toBe('$(echo hi); ls\n')
  })

  it('runs in the given directory', async () => {
    const result = await run(node, ['-p', 'process.cwd()'], { cwd: '/' })
    expect(result.stdout).toBe('/\n')
  })

  it('passes the given environment only', async () => {
    const result = await run(node, ['-p', 'String(process.env.HOME) + process.env.ONE'], {
      env: { ONE: '1' },
    })
    expect(result.stdout).toBe('undefined1\n')
  })

  it('reports -1 when the process is killed by a signal', async () => {
    const result = await run(node, ['-e', 'process.kill(process.pid, "SIGKILL")'])
    expect(result.code).toBe(-1)
  })

  it('ignores a closed stdin when the process exits before reading', async () => {
    const result = await run(node, ['-e', '0'], { input: 'x'.repeat(8 * 1024 * 1024) })
    expect(result.code).toBe(0)
  })

  it('rejects when the program does not exist', async () => {
    await expect(run('/nonexistent/program', [])).rejects.toThrow('ENOENT')
  })

  it('kills the process and rejects after the timeout', async () => {
    await expect(
      run(node, ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 100 }),
    ).rejects.toThrow('timed out')
  })

  it('keeps at most 1 MiB of each stream', async () => {
    const script =
      'process.stdout.write("a".repeat(3 * 1024 * 1024)); process.stderr.write("b".repeat(2 * 1024 * 1024))'
    const result = await run(node, ['-e', script])
    expect(result.stdout).toHaveLength(1024 * 1024)
    expect(result.stderr).toHaveLength(1024 * 1024)
  })
})
