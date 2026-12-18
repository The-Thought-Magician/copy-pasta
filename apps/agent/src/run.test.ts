import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { run } from './run.ts'

const node = process.execPath

describe('run', () => {
  it('keeps at most maxOutput bytes of each stream', async () => {
    const script = 'process.stdout.write("a".repeat(5000)); process.stderr.write("b".repeat(5000))'
    const result = await run(node, ['-e', script], { maxOutput: 100 })
    expect(result.stdout).toBe('a'.repeat(100))
    expect(result.stderr).toBe('b'.repeat(100))
    expect((await run(node, ['-e', script])).stdout).toHaveLength(5000)
  })

  it('keeps every byte of binary output', async () => {
    const script = 'process.stdout.write(Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x80, 0xe9]))'
    const result = await run(node, ['-e', script], { binary: true })
    expect([...Buffer.from(result.stdout, 'latin1')]).toEqual([0xff, 0xd8, 0xff, 0, 0x80, 0xe9])
  })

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

  describe('with quiet', () => {
    // Like wl-copy and xclip, the program leaves a child behind that holds its output open.
    const holder =
      'const { spawn } = require("node:child_process");' +
      'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "inherit", detached: true });' +
      'require("node:fs").writeFileSync(process.argv[1], String(child.pid));' +
      'child.unref(); process.exit(4)'

    async function leave(options: { quiet?: boolean }) {
      const pidFile = join(await scratchDir(), 'pid')
      const started = run(node, ['-e', holder, pidFile], { ...options, timeoutMs: 1500 })
      const stop = async () => {
        const pid = Number(await readFile(pidFile, 'utf8').catch(() => '0'))
        if (pid > 0) process.kill(pid)
      }
      return { started, stop }
    }

    it('does not wait for a child that keeps the output open', async () => {
      const { started, stop } = await leave({ quiet: true })
      try {
        expect(await started).toEqual({ code: 4, stdout: '', stderr: '' })
      } finally {
        await stop()
      }
    })

    it('waits for it without quiet, which is why the flag exists', async () => {
      const { started, stop } = await leave({})
      try {
        await expect(started).rejects.toThrow('timed out')
      } finally {
        await stop()
      }
    })

    it('still passes stdin and reports a failed start and a timeout', async () => {
      const script = 'process.stdin.on("data", (d) => process.exit(d.length === 3 ? 7 : 0))'
      expect((await run(node, ['-e', script], { input: 'abc', quiet: true })).code).toBe(7)
      await expect(run('/nonexistent/program', [], { quiet: true })).rejects.toThrow('ENOENT')
      await expect(
        run(node, ['-e', 'setTimeout(() => {}, 60000)'], { quiet: true, timeoutMs: 100 }),
      ).rejects.toThrow('timed out')
    })
  })
})
