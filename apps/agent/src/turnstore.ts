import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes, toBase64Url } from '@copy-pasta/protocol'
import { z } from 'zod'
import { check, parseJson, readSecretFile, writeFileAtomic } from './store.ts'

// What `copypasta turn` keeps in ~/.config/copy-pasta, next to config.json: the settings of the TURN server, its
// shared secret and the Namecheap dynamic DNS password. The secret and the password are 0600 files, like config.json.
const SETTINGS = 'turn.json'
const SECRET = 'turn-secret'
const DDNS_PASSWORD = 'ddns-password'
const DDNS_STATE = 'ddns-state.json'
const SECRET_BYTES = 48
const MIN_SECRET = 16

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
// The server program checks the same rule; it keeps anything that could end a quote or a command line out.
export const HOST_NAME = new RegExp(`^(?:${LABEL}\\.)+[a-z]{2,63}$`)
const DOMAIN = new RegExp(`^${LABEL}(?:\\.${LABEL})*\\.[a-z]{2,63}$`)
export const PORT_RANGE = /^\d{4,5}-\d{4,5}$/

export type TurnSettings = z.infer<typeof settingsSchema>

const settingsSchema = z.strictObject({
  name: z.string().regex(HOST_NAME),
  host: z.string().regex(new RegExp(`^${LABEL}(?:\\.${LABEL})*$`)),
  domain: z.string().regex(DOMAIN),
  relayPorts: z.string().regex(PORT_RANGE),
  // The hardware address of the home router, recorded by `ddns set`; see gateway.ts.
  homeGateway: z
    .string()
    .regex(/^[0-9A-F]{2}(?:-[0-9A-F]{2}){5}$/)
    .optional(),
  ipService: z
    .string()
    .refine((text) => {
      try {
        return new URL(text).protocol === 'https:'
      } catch {
        return false
      }
    })
    .optional(),
})

/** Namecheap wants the host and the registered domain apart: `turn.example.com` is host `turn` of `example.com`. */
export function splitName(
  input: string,
  domain?: string,
): { name: string; host: string; domain: string } {
  const name = input.toLowerCase()
  if (!HOST_NAME.test(name) || name.length > 253) {
    throw new Error(`${JSON.stringify(input)} is not a host name such as turn.example.com`)
  }
  if (domain !== undefined) {
    const given = domain.toLowerCase()
    const host = name.slice(0, -(given.length + 1))
    if (!DOMAIN.test(given) || !name.endsWith(`.${given}`) || host === '') {
      throw new Error('--domain must be the part of --name after the host, such as example.com')
    }
    return { name, host, domain: given }
  }
  const [host = '', ...rest] = name.split('.')
  if (rest.length < 2) {
    throw new Error(`${name} needs a host and a domain, such as turn.example.com, or pass --domain`)
  }
  return { name, host, domain: rest.join('.') }
}

export async function loadTurn(dir: string): Promise<TurnSettings | undefined> {
  const text = await readSecretFile(join(dir, SETTINGS))
  return text === undefined ? undefined : check(settingsSchema, parseJson(text, SETTINGS), SETTINGS)
}

export async function saveTurn(dir: string, settings: TurnSettings): Promise<void> {
  await writeFileAtomic(join(dir, SETTINGS), `${JSON.stringify(settings, null, 2)}\n`)
}

export async function readTurnSecret(dir: string): Promise<string | undefined> {
  const text = (await readSecretFile(join(dir, SECRET)))?.trim()
  if (text !== undefined && text.length < MIN_SECRET) throw new Error(`${SECRET} is too short`)
  return text
}

export async function ensureTurnSecret(dir: string): Promise<string> {
  const existing = await readTurnSecret(dir)
  if (existing !== undefined) return existing
  const secret = toBase64Url(randomBytes(SECRET_BYTES))
  await writeFileAtomic(join(dir, SECRET), `${secret}\n`)
  return secret
}

export async function storeDdnsPassword(dir: string, password: string): Promise<void> {
  await writeFileAtomic(join(dir, DDNS_PASSWORD), `${password.trim()}\n`)
}

export async function readDdnsPassword(dir: string): Promise<string | undefined> {
  const text = (await readSecretFile(join(dir, DDNS_PASSWORD)))?.trim()
  return text === '' ? undefined : text
}

export const ddnsStatePath = (dir: string): string => join(dir, DDNS_STATE)

export async function clearTurnFiles(dir: string): Promise<void> {
  for (const name of [SETTINGS, SECRET, DDNS_PASSWORD, DDNS_STATE]) {
    await unlink(join(dir, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}
