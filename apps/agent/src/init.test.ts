import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { type InitIo, readRelaySecret, runInit } from './init.ts'
import { loadConfig } from './store.ts'

const ORIGIN = 'https://paste.example.com'
const REDIS = 'rediss://default:hunter2pass@example-1234.upstash.io:6379'

type Setup = { tty?: boolean; lines?: (string | undefined)[]; stdin?: string }

async function rig(setup: Setup = {}) {
  const dir = join(await scratchDir(), 'copy-pasta')
  const shown: string[] = []
  const asked: string[] = []
  const lines = [...(setup.lines ?? [ORIGIN])]
  const hidden = [...(setup.lines ?? []).slice(1)]
  const io: InitIo = {
    dir,
    tty: setup.tty ?? false,
    write: (text) => shown.push(text),
    readLine: async () => {
      asked.push('line')
      return lines.shift()
    },
    readHidden: async () => {
      asked.push('hidden')
      return hidden.shift()
    },
    readStdin: async () => setup.stdin ?? `${ORIGIN}\n${REDIS}\n`,
  }
  return { io, dir, shown, asked }
}

async function mode(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777
}

describe('runInit from standard input', () => {
  it('writes a valid config that loadConfig accepts, with a fresh 48-byte secret', async () => {
    const r = await rig()
    await runInit(r.io)
    const config = await loadConfig(r.dir)
    expect(config.origin).toBe(ORIGIN)
    expect(config.redisUrl).toBe(REDIS)
    expect(Buffer.from(config.relaySecret, 'base64url')).toHaveLength(48)
    expect(await mode(r.dir)).toBe(0o700)
    expect(await mode(join(r.dir, 'config.json'))).toBe(0o600)
    expect(await readdir(r.dir)).toEqual(['config.json'])
  })

  it('makes a different secret each time', async () => {
    const first = await rig()
    const second = await rig()
    await runInit(first.io)
    await runInit(second.io)
    expect((await loadConfig(first.dir)).relaySecret).not.toBe(
      (await loadConfig(second.dir)).relaySecret,
    )
  })

  it('never prints the secret or the Redis URL', async () => {
    const r = await rig()
    await runInit(r.io)
    const secret = (await loadConfig(r.dir)).relaySecret
    const output = r.shown.join('')
    expect(output).not.toContain(secret)
    expect(output).not.toContain('hunter2pass')
    expect(output).toContain(join(r.dir, 'config.json'))
  })

  it('accepts windows line endings and surrounding spaces', async () => {
    const r = await rig({ stdin: ` ${ORIGIN} \r\n ${REDIS}\r\n` })
    await runInit(r.io)
    expect((await loadConfig(r.dir)).origin).toBe(ORIGIN)
  })

  it.each([
    ['', 'expected the web address and the Redis URL'],
    [`${ORIGIN}\n`, 'expected the web address and the Redis URL'],
  ])('refuses input %j that is too short', async (stdin, message) => {
    const r = await rig({ stdin })
    await expect(runInit(r.io)).rejects.toThrow(message)
    expect(await readdir(r.dir).catch(() => [])).toEqual([])
  })
})

describe('runInit on a terminal', () => {
  it('asks for the address with echo and the Redis URL without', async () => {
    const r = await rig({ tty: true, lines: [ORIGIN, REDIS] })
    await runInit(r.io)
    expect(r.asked).toEqual(['line', 'hidden'])
    expect((await loadConfig(r.dir)).redisUrl).toBe(REDIS)
    expect(r.shown.join('')).not.toContain('hunter2pass')
  })

  it.each([[[undefined]], [[ORIGIN, undefined]]])(
    'stops when input ends early: %j',
    async (lines) => {
      const r = await rig({ tty: true, lines })
      await expect(runInit(r.io)).rejects.toThrow('cancelled')
      expect(await readdir(r.dir).catch(() => [])).toEqual([])
    },
  )
})

describe('runInit checks', () => {
  it.each([
    ['http://paste.example.com', REDIS, 'origin'],
    [`${ORIGIN}/`, REDIS, 'origin'],
    ['paste.example.com', REDIS, 'origin'],
    [ORIGIN, 'redis://example.upstash.io:6379', 'redisUrl'],
    [ORIGIN, 'not a url', 'redisUrl'],
  ])('refuses %s and %s, naming %s but not the values', async (origin, redis, field) => {
    const r = await rig({ stdin: `${origin}\n${redis}\n` })
    const error = await runInit(r.io).then(
      () => undefined,
      (e: Error) => e,
    )
    expect(error?.message).toContain(`config is invalid: ${field}`)
    expect(error?.message).not.toContain(redis)
    expect(await readdir(r.dir).catch(() => [])).toEqual([])
  })

  it('refuses to overwrite a config and leaves it alone', async () => {
    const r = await rig()
    await mkdir(r.dir, { mode: 0o700 })
    const path = join(r.dir, 'config.json')
    await writeFile(path, 'keep me', { mode: 0o600 })
    await expect(runInit(r.io)).rejects.toThrow(`${path} already exists; not overwriting it`)
    expect(await readFile(path, 'utf8')).toBe('keep me')
    expect(r.asked).toEqual([])
  })

  it('reports a folder path that cannot be looked at', async () => {
    const r = await rig()
    const blocker = join(await scratchDir(), 'file')
    await writeFile(blocker, '')
    await expect(runInit({ ...r.io, dir: join(blocker, 'x') })).rejects.toThrow('ENOTDIR')
  })

  it('refuses a folder that others can read', async () => {
    const r = await rig()
    await mkdir(r.dir)
    await chmod(r.dir, 0o755)
    await expect(runInit(r.io)).rejects.toThrow('readable by group or others')
  })
})

describe('readRelaySecret', () => {
  async function withConfig(): Promise<string> {
    const r = await rig()
    await runInit(r.io)
    return r.dir
  }

  it('returns the secret when stdout is a pipe', async () => {
    const dir = await withConfig()
    expect(await readRelaySecret(dir, false)).toBe((await loadConfig(dir)).relaySecret)
  })

  it('refuses to print to a terminal', async () => {
    const dir = await withConfig()
    const error = await readRelaySecret(dir, true).then(
      () => undefined,
      (e: Error) => e,
    )
    expect(error?.message).toContain('not printing the secret to a terminal')
    expect(error?.message).not.toContain((await loadConfig(dir)).relaySecret)
  })

  it('says so when there is no config', async () => {
    const dir = join(await scratchDir(), 'none')
    await expect(readRelaySecret(dir, false)).rejects.toThrow('is missing')
  })
})
