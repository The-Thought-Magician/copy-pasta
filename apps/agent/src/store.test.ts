import { chmod, mkdir, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import {
  type Device,
  ensureDir,
  loadConfig,
  loadIdentity,
  openDevices,
  readSecretFile,
  rpIdOf,
  writeFileAtomic,
} from './store.ts'

const SECRET = 'x'.repeat(40)
const config = {
  redisUrl: 'redis://127.0.0.1:6379',
  relaySecret: SECRET,
  origin: 'https://paste.example.com',
}

function device(id: string, extra: Partial<Device> = {}): Device {
  return {
    id,
    name: `phone ${id}`,
    deviceKey: 'dk',
    credentialId: `cred-${id}`,
    credentialPublicKey: 'pk',
    counter: 0,
    addedAt: 1000,
    ...extra,
  }
}

async function mode(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777
}

describe('ensureDir', () => {
  it('creates a missing directory with mode 0700', async () => {
    const dir = join(await scratchDir(), 'a', 'b')
    await ensureDir(dir)
    expect(await mode(dir)).toBe(0o700)
  })

  it('accepts an existing 0700 directory', async () => {
    const dir = await scratchDir()
    await chmod(dir, 0o700)
    await expect(ensureDir(dir)).resolves.toBeUndefined()
  })

  it.each([0o750, 0o705, 0o755])('refuses a directory with mode %o', async (bits) => {
    const dir = await scratchDir()
    await chmod(dir, bits)
    await expect(ensureDir(dir)).rejects.toThrow('readable by group or others')
  })

  it('refuses a path that is not a directory', async () => {
    const dir = await scratchDir()
    const file = join(dir, 'f')
    await writeFile(file, 'x', { mode: 0o600 })
    await expect(ensureDir(file)).rejects.toThrow('EEXIST')
  })

  it('refuses a symlink to a directory', async () => {
    const dir = await scratchDir()
    const target = join(dir, 'real')
    await mkdir(target, { mode: 0o700 })
    await symlink(target, join(dir, 'link'))
    await expect(ensureDir(join(dir, 'link'))).rejects.toThrow('not a directory')
  })
})

describe('writeFileAtomic', () => {
  it('writes a 0600 file', async () => {
    const dir = await scratchDir()
    const file = join(dir, 'f.json')
    await writeFileAtomic(file, 'hello')
    expect(await readFile(file, 'utf8')).toBe('hello')
    expect(await mode(file)).toBe(0o600)
  })

  it('replaces an existing file and leaves no temporary file', async () => {
    const dir = await scratchDir()
    const file = join(dir, 'f.json')
    await writeFileAtomic(file, 'one')
    await writeFileAtomic(file, 'two')
    expect(await readFile(file, 'utf8')).toBe('two')
    expect(await readdir(dir)).toEqual(['f.json'])
  })

  it('removes the temporary file and keeps the old content when the rename fails', async () => {
    const dir = await scratchDir()
    const file = join(dir, 'target')
    await mkdir(file)
    await expect(writeFileAtomic(file, 'x')).rejects.toThrow()
    expect(await readdir(dir)).toEqual(['target'])
  })
})

describe('readSecretFile', () => {
  it('returns undefined for a missing file', async () => {
    const dir = await scratchDir()
    expect(await readSecretFile(join(dir, 'nope'))).toBeUndefined()
  })

  it('reads a 0600 file', async () => {
    const dir = await scratchDir()
    const file = join(dir, 'f')
    await writeFile(file, 'abc', { mode: 0o600 })
    expect(await readSecretFile(file)).toBe('abc')
  })

  it.each([0o640, 0o604, 0o644, 0o660])('refuses mode %o', async (bits) => {
    const dir = await scratchDir()
    const file = join(dir, 'f')
    await writeFile(file, 'abc')
    await chmod(file, bits)
    await expect(readSecretFile(file)).rejects.toThrow('readable by group or others')
  })

  it('refuses a symlink', async () => {
    const dir = await scratchDir()
    const real = join(dir, 'real')
    await writeFile(real, 'abc', { mode: 0o600 })
    await symlink(real, join(dir, 'link'))
    await expect(readSecretFile(join(dir, 'link'))).rejects.toThrow('not a regular file')
  })

  it('passes other errors through', async () => {
    const dir = await scratchDir()
    await writeFile(join(dir, 'f'), 'x')
    await expect(readSecretFile(join(dir, 'f', 'g'))).rejects.toThrow('ENOTDIR')
  })
})

describe('loadConfig', () => {
  async function withConfig(value: unknown): Promise<string> {
    const dir = await scratchDir()
    await writeFile(join(dir, 'config.json'), JSON.stringify(value), { mode: 0o600 })
    return dir
  }

  it('loads a valid config', async () => {
    expect(await loadConfig(await withConfig(config))).toEqual(config)
  })

  it('explains a missing config', async () => {
    await expect(loadConfig(await scratchDir())).rejects.toThrow('config.json is missing')
  })

  it('refuses a readable config', async () => {
    const dir = await withConfig(config)
    await chmod(join(dir, 'config.json'), 0o644)
    await expect(loadConfig(dir)).rejects.toThrow('readable by group or others')
  })

  it('refuses text that is not JSON', async () => {
    const dir = await scratchDir()
    await writeFile(join(dir, 'config.json'), '{', { mode: 0o600 })
    await expect(loadConfig(dir)).rejects.toThrow('config.json is not valid JSON')
  })

  it.each([
    ['unknown key', { ...config, extra: 1 }],
    ['short relay secret', { ...config, relaySecret: 'short' }],
    ['non-redis url', { ...config, redisUrl: 'http://x' }],
    ['redis url that is not a URL', { ...config, redisUrl: 'not a url' }],
    ['plain redis to a remote host', { ...config, redisUrl: 'redis://:pw@cache.example.com:6379' }],
    [
      'redis host that only starts like localhost',
      { ...config, redisUrl: 'redis://localhost.example.com' },
    ],
    ['origin with a path', { ...config, origin: 'https://a.example/x' }],
    ['plain http origin', { ...config, origin: 'http://a.example' }],
    ['origin that is not a URL', { ...config, origin: 'nope' }],
    ['missing field', { redisUrl: config.redisUrl, origin: config.origin }],
  ])('refuses %s', async (_name, value) => {
    await expect(loadConfig(await withConfig(value))).rejects.toThrow('config.json is invalid')
  })

  it('allows plain redis for loopback hosts and tls redis anywhere', async () => {
    for (const redisUrl of [
      'redis://localhost:6379',
      'redis://:pw@[::1]:6379',
      'rediss://:pw@cache.example.com:6380',
    ]) {
      const value = { ...config, redisUrl }
      expect(await loadConfig(await withConfig(value))).toEqual(value)
    }
  })

  it('names the redis field and not its value when it is refused', async () => {
    const dir = await withConfig({ ...config, redisUrl: 'redis://:hunter2@cache.example.com' })
    const error = await loadConfig(dir).catch((caught: Error) => caught)
    expect(String(error)).toContain('config.json is invalid: redisUrl')
    expect(String(error)).not.toMatch(/hunter2|cache/)
  })

  it('allows plain http for localhost', async () => {
    const local = { ...config, origin: 'http://localhost:5173' }
    expect(await loadConfig(await withConfig(local))).toEqual(local)
  })

  it('does not put config values in an error', async () => {
    const dir = await withConfig({ ...config, redisUrl: 'http://user:hunter2@x' })
    const error = await loadConfig(dir).catch((caught: Error) => caught)
    expect(String(error)).not.toMatch(/hunter2/)
  })
})

describe('rpIdOf', () => {
  it('is the hostname of the origin', () => {
    expect(rpIdOf(config)).toBe('paste.example.com')
    expect(rpIdOf({ ...config, origin: 'http://localhost:5173' })).toBe('localhost')
  })
})

describe('loadIdentity', () => {
  it('creates a key on first run and loads the same key later', async () => {
    const dir = await scratchDir()
    const first = await loadIdentity(dir)
    expect(first.publicKey).toHaveLength(65)
    expect(await mode(join(dir, 'identity.json'))).toBe(0o600)
    const second = await loadIdentity(dir)
    expect(second.publicKey).toEqual(first.publicKey)
  })

  it('refuses a readable identity file', async () => {
    const dir = await scratchDir()
    await loadIdentity(dir)
    await chmod(join(dir, 'identity.json'), 0o640)
    await expect(loadIdentity(dir)).rejects.toThrow('readable by group or others')
  })

  it('refuses a damaged identity file', async () => {
    const dir = await scratchDir()
    await writeFile(join(dir, 'identity.json'), '{"kty":"EC"}', { mode: 0o600 })
    await expect(loadIdentity(dir)).rejects.toThrow('identity.json is invalid')
    await writeFile(join(dir, 'identity.json'), 'nope', { mode: 0o600 })
    await expect(loadIdentity(dir)).rejects.toThrow('identity.json is invalid')
  })
})

describe('devices', () => {
  it('starts empty when the file is missing', async () => {
    const devices = await openDevices(await scratchDir())
    expect(devices.list()).toEqual([])
    expect(devices.get('x')).toBeUndefined()
  })

  it('persists add, update and remove across a reopen', async () => {
    const dir = await scratchDir()
    const devices = await openDevices(dir)
    await devices.add(device('a'))
    await devices.add(device('b'))
    await devices.setCounter('a', 7)
    expect(devices.get('a')).toEqual(device('a', { counter: 7 }))
    expect(await mode(join(dir, 'devices.json'))).toBe(0o600)
    const again = await openDevices(dir)
    expect(again.list().map((d) => [d.id, d.counter])).toEqual([
      ['a', 7],
      ['b', 0],
    ])
    expect(await again.remove('a')).toBe(true)
    expect(await again.remove('a')).toBe(false)
    expect((await openDevices(dir)).list().map((d) => d.id)).toEqual(['b'])
  })

  it('refuses a duplicate id and an unknown id for the counter', async () => {
    const devices = await openDevices(await scratchDir())
    await devices.add(device('a'))
    await expect(devices.add(device('a'))).rejects.toThrow('device exists')
    await expect(devices.setCounter('zz', 1)).rejects.toThrow('unknown device')
  })

  it('keeps every device when writes overlap', async () => {
    const dir = await scratchDir()
    const devices = await openDevices(dir)
    await Promise.all(['a', 'b', 'c', 'd'].map((id) => devices.add(device(id))))
    expect((await openDevices(dir)).list()).toHaveLength(4)
  })

  it('keeps memory unchanged when the write fails', async () => {
    const dir = await scratchDir()
    const devices = await openDevices(dir)
    await mkdir(join(dir, 'devices.json'))
    await expect(devices.add(device('a'))).rejects.toThrow()
    expect(devices.list()).toEqual([])
  })

  it('refuses a readable or damaged file', async () => {
    const dir = await scratchDir()
    await writeFile(join(dir, 'devices.json'), '{"devices":[]}', { mode: 0o644 })
    await expect(openDevices(dir)).rejects.toThrow('readable by group or others')
    await chmod(join(dir, 'devices.json'), 0o600)
    await writeFile(join(dir, 'devices.json'), '{"devices":[{"id":1}]}')
    await expect(openDevices(dir)).rejects.toThrow('devices.json is invalid')
    await writeFile(join(dir, 'devices.json'), 'nope')
    await expect(openDevices(dir)).rejects.toThrow('devices.json is not valid JSON')
  })
})
