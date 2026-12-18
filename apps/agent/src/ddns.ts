import { readFile } from 'node:fs/promises'
import type { Logger } from './log.ts'
import { writeFileAtomic } from './store.ts'
import type { Timers } from './timers.ts'
import { every } from './timers.ts'
import { ddnsStatePath, loadTurn, readDdnsPassword } from './turnstore.ts'

// Keeps the name of the home TURN server pointing at the home address, through Namecheap's dynamic DNS.
// Every five minutes: one plain HTTPS GET asks a public "what is my address" service; only when the answer differs
// from the last one that was stored is Namecheap called. Neither the password nor the update URL is ever logged.
export const DEFAULT_IP_SERVICE = 'https://api.ipify.org'
export const CHECK_MS = 5 * 60_000
const FIRST_CHECK_MS = 10_000
const UPDATE_URL = 'https://dynamicdns.park-your-domain.com/update'
const MAX_REASON = 80

export type FetchText = (url: string) => Promise<{ status: number; text: string }>
export type DdnsDeps = {
  dir: string
  fetchText: FetchText
  timers: Timers
  log: Logger
  /** The hardware address of the default gateway, or undefined when it cannot be read; see gateway.ts. */
  gateway(): Promise<string | undefined>
}
export type DdnsResult = 'skipped' | 'away' | 'unchanged' | 'updated' | 'failed'

const OCTET = /^(?:0|[1-9]\d{0,2})$/

/** A public IPv4 address from the text a service answered, or undefined. */
export function parseIPv4(text: string): string | undefined {
  const parts = text.trim().split('.')
  const octets = parts.map((part) => (OCTET.test(part) ? Number(part) : Number.NaN))
  if (octets.length !== 4 || octets.some((octet) => !(octet >= 0 && octet <= 255))) return undefined
  const [a, b, c] = octets as [number, number, number]
  const unusable =
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 198 && (b === 18 || b === 19))
  return unusable ? undefined : parts.join('.')
}

export function parseNamecheap(xml: string): { ok: true } | { ok: false; reason: string } {
  const count = /<ErrCount>(\d+)<\/ErrCount>/.exec(xml)?.[1]
  if (count === undefined) return { ok: false, reason: 'the reply was not understood' }
  if (Number(count) === 0) return { ok: true }
  const texts = [...xml.matchAll(/<Err\d+>([^<]*)<\/Err\d+>/g)].map((match) => match[1] as string)
  const plain = texts
    .join('; ')
    .replace(/[^A-Za-z0-9 .,';-]/g, '')
    .slice(0, MAX_REASON)
  return { ok: false, reason: plain === '' ? 'an error without a text' : plain }
}

async function lastAddress(dir: string): Promise<string | undefined> {
  try {
    const state: unknown = JSON.parse(await readFile(ddnsStatePath(dir), 'utf8'))
    const ip = (state as { ip?: unknown } | null)?.ip
    return typeof ip === 'string' ? ip : undefined
  } catch {
    return undefined
  }
}

export function createDdns({ dir, fetchText, timers, log, gateway }: DdnsDeps) {
  // A laptop that is offline would repeat the same failure all day; one line per change of reason is enough.
  let lastFailure: string | undefined
  const fail = (step: string, reason: string): DdnsResult => {
    if (lastFailure !== `${step}:${reason}`) log('ddns.failed', { step, reason })
    lastFailure = `${step}:${reason}`
    return 'failed'
  }
  // The address of a network that was found not to be home, so that it is not asked about again every 5 minutes.
  let awayAddress: string | undefined

  async function check(): Promise<DdnsResult> {
    const settings = await loadTurn(dir).catch(() => 'broken' as const)
    if (settings === 'broken') return fail('settings', 'turn.json could not be read')
    const password = await readDdnsPassword(dir).catch(() => undefined)
    if (settings === undefined || password === undefined) return 'skipped'

    const answer = await fetchText(settings.ipService ?? DEFAULT_IP_SERVICE).catch(() => undefined)
    if (answer === undefined) return fail('address', 'the address service could not be reached')
    if (answer.status !== 200) {
      return fail('address', `the address service answered ${answer.status}`)
    }
    const ip = parseIPv4(answer.text)
    if (ip === undefined) {
      return fail('address', 'the address service did not give a public IPv4 address')
    }
    if ((await lastAddress(dir)) === ip) {
      lastFailure = undefined
      return 'unchanged'
    }

    // The name follows the home address only. Away from home the address is someone else's, and moving the name
    // there would send the TURN logins of every phone to a stranger's router.
    if (settings.homeGateway === undefined) {
      return fail(
        'settings',
        'the home network is not recorded; run copypasta turn ddns set at home',
      )
    }
    if (ip === awayAddress) return 'away'
    const here = await gateway()
    if (here === undefined) return fail('network', 'could not tell which network this is')
    if (here !== settings.homeGateway) {
      awayAddress = ip
      if (lastFailure !== 'away') log('ddns.skipped', { reason: 'away from the home network' })
      lastFailure = 'away'
      return 'away'
    }
    awayAddress = undefined

    const url = new URL(UPDATE_URL)
    url.searchParams.set('host', settings.host)
    url.searchParams.set('domain', settings.domain)
    url.searchParams.set('password', password)
    url.searchParams.set('ip', ip)
    const reply = await fetchText(url.toString()).catch(() => undefined)
    if (reply === undefined) return fail('update', 'Namecheap could not be reached')
    if (reply.status !== 200) return fail('update', `Namecheap answered ${reply.status}`)
    const verdict = parseNamecheap(reply.text)
    if (!verdict.ok) return fail('update', verdict.reason)
    await writeFileAtomic(ddnsStatePath(dir), `${JSON.stringify({ ip })}\n`)
    lastFailure = undefined
    log('ddns.updated')
    return 'updated'
  }

  return {
    checkOnce: (): Promise<DdnsResult> => check(),
    start(): () => void {
      let busy = false
      const tick = (): void => {
        if (busy) return
        busy = true
        void check().finally(() => {
          busy = false
        })
      }
      const first = timers.after(FIRST_CHECK_MS, tick)
      const repeat = every(timers, CHECK_MS, tick)
      return () => {
        first()
        repeat()
      }
    },
  }
}
