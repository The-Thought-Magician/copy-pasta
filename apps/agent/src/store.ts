import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  exportIdentity,
  generateIdentity,
  type Identity,
  importIdentity,
  utf8,
} from '@copy-pasta/protocol'
import { z } from 'zod'

const GROUP_OTHER = 0o077

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const info = await lstat(dir)
  if (!info.isDirectory()) throw new Error(`${dir} is not a directory`)
  if (info.mode & GROUP_OTHER) throw new Error(`${dir} is readable by group or others`)
}

export async function writeFileAtomic(path: string, text: string): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(text)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await rename(temp, path)
  } catch (error) {
    await unlink(temp)
    throw error
  }
}

export async function readSecretFile(path: string): Promise<string | undefined> {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!info) return undefined
  if (!info.isFile()) throw new Error(`${path} is not a regular file`)
  if (info.mode & GROUP_OTHER) throw new Error(`${path} is readable by group or others`)
  return readFile(path, 'utf8')
}

export function parseJson(text: string, name: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${name} is not valid JSON`)
  }
}

export function check<T extends z.ZodType>(schema: T, value: unknown, name: string): z.infer<T> {
  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || '(file)'))]
  throw new Error(`${name} is invalid: ${fields.join(', ')}`)
}

const originSchema = z.string().refine((text) => {
  try {
    const url = new URL(text)
    const secure =
      url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost')
    return secure && url.origin === text
  } catch {
    return false
  }
})

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

const redisUrlSchema = z.string().refine((text) => {
  try {
    const url = new URL(text)
    return url.protocol === 'rediss:' || (url.protocol === 'redis:' && LOOPBACK.has(url.hostname))
  } catch {
    return false
  }
})

const configSchema = z.strictObject({
  redisUrl: redisUrlSchema,
  relaySecret: z.string().refine((text) => utf8(text).length >= 32),
  origin: originSchema,
})

export type Config = z.infer<typeof configSchema>

export function checkConfig(value: unknown, name = 'config.json'): Config {
  return check(configSchema, value, name)
}

export async function loadConfig(dir: string): Promise<Config> {
  const text = await readSecretFile(join(dir, 'config.json'))
  if (text === undefined) throw new Error(`${join(dir, 'config.json')} is missing`)
  return checkConfig(parseJson(text, 'config.json'))
}

export function rpIdOf(config: Pick<Config, 'origin'>): string {
  return new URL(config.origin).hostname
}

export async function loadIdentity(dir: string): Promise<Identity> {
  const path = join(dir, 'identity.json')
  const text = await readSecretFile(path)
  if (text === undefined) {
    const identity = await generateIdentity(true)
    await writeFileAtomic(path, JSON.stringify(await exportIdentity(identity)))
    return importIdentity(await exportIdentity(identity))
  }
  try {
    return await importIdentity(parseJson(text, 'identity.json'))
  } catch {
    throw new Error('identity.json is invalid')
  }
}

const deviceSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  name: z.string(),
  deviceKey: z.string(),
  credentialId: z.string(),
  credentialPublicKey: z.string(),
  counter: z.number().int().nonnegative(),
  addedAt: z.number().int().nonnegative(),
})
const devicesSchema = z.strictObject({ devices: z.array(deviceSchema) })

export type Device = z.infer<typeof deviceSchema>

export type DeviceStore = {
  list(): Device[]
  get(id: string): Device | undefined
  add(device: Device): Promise<void>
  remove(id: string): Promise<boolean>
  setCounter(id: string, counter: number): Promise<void>
}

export async function openDevices(dir: string): Promise<DeviceStore> {
  const path = join(dir, 'devices.json')
  const text = await readSecretFile(path)
  let devices =
    text === undefined
      ? []
      : check(devicesSchema, parseJson(text, 'devices.json'), 'devices.json').devices
  let tail: Promise<unknown> = Promise.resolve()

  function change<T>(edit: (current: Device[]) => { next: Device[]; result: T }): Promise<T> {
    const run = async (): Promise<T> => {
      const { next, result } = edit(devices)
      await writeFileAtomic(path, JSON.stringify({ devices: next }))
      devices = next
      return result
    }
    const done = tail.then(run)
    tail = done.catch(() => undefined)
    return done
  }

  return {
    list: () => devices.map((device) => ({ ...device })),
    get: (id) => {
      const found = devices.find((device) => device.id === id)
      return found && { ...found }
    },
    add: (device) =>
      change((current) => {
        if (current.some((existing) => existing.id === device.id)) throw new Error('device exists')
        return { next: [...current, { ...device }], result: undefined }
      }),
    remove: (id) =>
      change((current) => ({
        next: current.filter((device) => device.id !== id),
        result: current.some((device) => device.id === id),
      })),
    setCounter: (id, counter) =>
      change((current) => {
        if (!current.some((device) => device.id === id)) throw new Error('unknown device')
        return {
          next: current.map((device) => (device.id === id ? { ...device, counter } : device)),
          result: undefined,
        }
      }),
  }
}
