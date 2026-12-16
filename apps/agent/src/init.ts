import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes, toBase64Url } from '@copy-pasta/protocol'
import { checkConfig, ensureDir, loadConfig } from './store.ts'

export type InitIo = {
  dir: string
  tty: boolean
  write(text: string): void
  readLine(): Promise<string | undefined>
  readHidden(): Promise<string | undefined>
  readStdin(): Promise<string>
}

const SECRET_BYTES = 48

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )
}

async function answers(io: InitIo): Promise<{ origin: string; redisUrl: string }> {
  if (!io.tty) {
    const [origin, redisUrl] = (await io.readStdin()).split('\n').map((line) => line.trim())
    if (!origin || !redisUrl)
      throw new Error('expected the web address and the Redis URL, one per line')
    return { origin, redisUrl }
  }
  io.write('Web address, for example https://paste.example.com: ')
  const origin = (await io.readLine())?.trim()
  if (origin === undefined) throw new Error('cancelled')
  io.write('Redis URL (not shown as you type): ')
  const redisUrl = (await io.readHidden())?.trim()
  if (redisUrl === undefined) throw new Error('cancelled')
  return { origin, redisUrl }
}

export async function runInit(io: InitIo): Promise<void> {
  const path = join(io.dir, 'config.json')
  if (await exists(path)) throw new Error(`${path} already exists; not overwriting it`)
  const { origin, redisUrl } = await answers(io)
  let config: ReturnType<typeof checkConfig>
  try {
    config = checkConfig(
      { redisUrl, relaySecret: toBase64Url(randomBytes(SECRET_BYTES)), origin },
      'config',
    )
  } catch (error) {
    throw new Error(
      `${(error as Error).message}; the web address looks like https://paste.example.com with no path, and the Redis URL starts with rediss://`,
    )
  }
  await ensureDir(io.dir)
  const file = await open(path, 'wx', 0o600)
  try {
    await file.writeFile(`${JSON.stringify(config, null, 2)}\n`)
    await file.sync()
  } finally {
    await file.close()
  }
  io.write(`wrote ${path}\n`)
}

export async function readRelaySecret(dir: string, stdoutIsTty: boolean): Promise<string> {
  if (stdoutIsTty) {
    throw new Error(
      'not printing the secret to a terminal; pipe it, for example: copypasta relay-secret | vercel env add RELAY_SECRET production --sensitive',
    )
  }
  return (await loadConfig(dir)).relaySecret
}
