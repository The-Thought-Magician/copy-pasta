import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { FakeTimers } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { CHECK_MS, createDdns, DEFAULT_IP_SERVICE, parseIPv4, parseNamecheap } from './ddns.ts'
import { saveTurn, storeDdnsPassword } from './turnstore.ts'

const PASSWORD = 'pw0123456789abcdefpw0123456789ab'
const OK_XML =
  '<?xml version="1.0"?><interface-response><Command>SETDNSHOST</Command><ErrCount>0</ErrCount><Done>true</Done></interface-response>'
const settings = {
  name: 'turn.example.com',
  host: 'turn',
  domain: 'example.com',
  relayPorts: '40000-40039',
}

type Reply = { status: number; text: string } | Error

const HOME = 'AA-BB-CC-00-11-22'

async function setup(
  options: { configured?: boolean; ipService?: string; recorded?: boolean } = {},
) {
  const dir = await scratchDir()
  const network = { gateway: HOME as string | undefined, asked: 0 }
  if (options.configured !== false) {
    await saveTurn(dir, {
      ...settings,
      ...(options.recorded === false ? {} : { homeGateway: HOME }),
      ...(options.ipService ? { ipService: options.ipService } : {}),
    })
    await storeDdnsPassword(dir, PASSWORD)
  }
  const urls: string[] = []
  const logs: string[] = []
  const replies: Reply[] = []
  const timers = new FakeTimers()
  const ddns = createDdns({
    dir,
    timers,
    fetchText: async (url) => {
      urls.push(url)
      const next = replies.shift() ?? { status: 500, text: '' }
      if (next instanceof Error) throw next
      return next
    },
    log: (event, fields) => logs.push(`${event} ${JSON.stringify(fields ?? {})}`),
    gateway: async () => {
      network.asked++
      return network.gateway
    },
  })
  return { dir, urls, logs, replies, timers, ddns, network }
}

describe('parseIPv4', () => {
  it.each([
    ['203.0.113.7\n', '203.0.113.7'],
    [' 8.8.8.8 ', '8.8.8.8'],
  ])('accepts %j', (text, ip) => {
    expect(parseIPv4(text)).toBe(ip)
  })

  it.each([
    '',
    'hello',
    '1.2.3',
    '1.2.3.4.5',
    '256.1.1.1',
    '01.2.3.4',
    '10.0.0.1',
    '192.168.1.1',
    '172.16.5.5',
    '127.0.0.1',
    '169.254.1.1',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '100.127.255.255',
    '172.31.255.255',
    '192.0.0.9',
    '198.19.0.1',
    '198.18.0.1',
    '255.255.255.255',
    '<html>1.2.3.4</html>',
    '2001:db8::1',
  ])('refuses %j', (text) => {
    expect(parseIPv4(text)).toBeUndefined()
  })
})

describe('parseIPv4 near the private ranges', () => {
  it.each([
    '100.63.255.255',
    '100.128.0.1',
    '169.253.0.1',
    '169.255.0.1',
    '172.15.255.255',
    '172.32.0.1',
    '192.167.0.1',
    '192.169.0.1',
    '192.0.1.1',
    '192.1.0.1',
    '198.17.255.255',
    '198.20.0.1',
    '199.18.0.1',
    '223.255.255.255',
    '8.8.8.8',
  ])('accepts %s', (ip) => {
    expect(parseIPv4(ip)).toBe(ip)
  })
})

describe('parseNamecheap', () => {
  it('reads success', () => {
    expect(parseNamecheap(OK_XML)).toEqual({ ok: true })
  })

  it('reads the error texts', () => {
    const xml =
      '<interface-response><ErrCount>2</ErrCount><errors><Err1>Passwords do not match</Err1><Err2>Second one</Err2></errors></interface-response>'
    expect(parseNamecheap(xml)).toEqual({ ok: false, reason: 'Passwords do not match; Second one' })
  })

  it('treats a reply that is not the expected XML as a failure', () => {
    expect(parseNamecheap('<html>Bad Gateway</html>')).toEqual({
      ok: false,
      reason: 'the reply was not understood',
    })
    expect(parseNamecheap('<ErrCount>1</ErrCount>')).toEqual({
      ok: false,
      reason: 'an error without a text',
    })
  })

  it('keeps only plain characters of an error text, and cuts it short', () => {
    const xml = `<ErrCount>1</ErrCount><Err1>${'a<b>&"x'.repeat(40)}</Err1>`
    const result = parseNamecheap(xml)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason.length).toBeLessThanOrEqual(80)
      expect(result.reason).toMatch(/^[A-Za-z0-9 .,';-]+$/)
    }
  })
})

describe('checkOnce', () => {
  it('does nothing before the TURN server and the DNS password are set up', async () => {
    const { ddns, urls } = await setup({ configured: false })
    expect(await ddns.checkOnce()).toBe('skipped')
    expect(urls).toEqual([])
  })

  it('does nothing when only the password is missing', async () => {
    const { ddns, urls, dir } = await setup({ configured: false })
    await saveTurn(dir, settings)
    expect(await ddns.checkOnce()).toBe('skipped')
    expect(urls).toEqual([])
  })

  it('does nothing when the password file is readable by others', async () => {
    const { ddns, urls, dir } = await setup()
    await chmod(join(dir, 'ddns-password'), 0o644)
    expect(await ddns.checkOnce()).toBe('skipped')
    expect(urls).toEqual([])
  })

  it('asks the address service, then updates Namecheap, then remembers the address', async () => {
    const { ddns, urls, replies, dir, logs, network } = await setup()
    replies.push({ status: 200, text: '203.0.113.7\n' }, { status: 200, text: OK_XML })
    expect(await ddns.checkOnce()).toBe('updated')
    expect(urls[0]).toBe(DEFAULT_IP_SERVICE)
    const update = new URL(urls[1] ?? '')
    expect(update.origin + update.pathname).toBe('https://dynamicdns.park-your-domain.com/update')
    expect(Object.fromEntries(update.searchParams)).toEqual({
      host: 'turn',
      domain: 'example.com',
      password: PASSWORD,
      ip: '203.0.113.7',
    })
    expect(JSON.parse(await readFile(join(dir, 'ddns-state.json'), 'utf8'))).toEqual({
      ip: '203.0.113.7',
    })
    expect(logs).toEqual(['ddns.updated {}'])
    expect(network.asked).toBe(1)
  })

  it('does not ask which network this is while the address has not changed', async () => {
    const { ddns, replies, network } = await setup()
    replies.push({ status: 200, text: '203.0.113.7' }, { status: 200, text: OK_XML })
    await ddns.checkOnce()
    replies.push({ status: 200, text: '203.0.113.7' })
    await ddns.checkOnce()
    expect(network.asked).toBe(1)
  })

  it('leaves the name alone away from home, says so once, and does not ask again for the same address', async () => {
    const { ddns, urls, replies, logs, network } = await setup()
    network.gateway = 'DE-AD-BE-EF-00-01'
    replies.push(
      { status: 200, text: '198.51.100.20' },
      { status: 200, text: '198.51.100.20' },
      { status: 200, text: '198.51.100.21' },
    )
    expect(await ddns.checkOnce()).toBe('away')
    expect(await ddns.checkOnce()).toBe('away')
    expect(await ddns.checkOnce()).toBe('away')
    expect(urls.filter((url) => url.includes('park-your-domain'))).toEqual([])
    expect(network.asked).toBe(2)
    expect(logs).toEqual(['ddns.skipped {"reason":"away from the home network"}'])
  })

  it('moves the name again once the laptop is back at home', async () => {
    const { ddns, urls, replies, logs, network } = await setup()
    network.gateway = 'DE-AD-BE-EF-00-01'
    replies.push({ status: 200, text: '198.51.100.20' })
    expect(await ddns.checkOnce()).toBe('away')
    network.gateway = HOME
    replies.push({ status: 200, text: '203.0.113.7' }, { status: 200, text: OK_XML })
    expect(await ddns.checkOnce()).toBe('updated')
    expect(new URL(urls.at(-1) ?? '').searchParams.get('ip')).toBe('203.0.113.7')
    expect(logs).toEqual([
      'ddns.skipped {"reason":"away from the home network"}',
      'ddns.updated {}',
    ])
  })

  it('does not move the name when it cannot tell which network this is', async () => {
    const { ddns, urls, replies, logs, network } = await setup()
    network.gateway = undefined
    replies.push({ status: 200, text: '203.0.113.7' })
    expect(await ddns.checkOnce()).toBe('failed')
    expect(urls).toHaveLength(1)
    expect(logs).toEqual([
      'ddns.failed {"step":"network","reason":"could not tell which network this is"}',
    ])
  })

  it('does not move the name when no home network was recorded', async () => {
    const { ddns, urls, replies, logs, network } = await setup({ recorded: false })
    replies.push({ status: 200, text: '203.0.113.7' })
    expect(await ddns.checkOnce()).toBe('failed')
    expect(urls).toHaveLength(1)
    expect(network.asked).toBe(0)
    expect(logs[0]).toContain('run copypasta turn ddns set at home')
  })

  it('does not call Namecheap again while the address is the same, even after a restart', async () => {
    const { ddns, urls, replies } = await setup()
    replies.push({ status: 200, text: '203.0.113.7' }, { status: 200, text: OK_XML })
    await ddns.checkOnce()
    replies.push({ status: 200, text: '203.0.113.7' })
    expect(await ddns.checkOnce()).toBe('unchanged')
    expect(urls).toHaveLength(3)
    expect(urls.filter((url) => url.includes('park-your-domain'))).toHaveLength(1)
  })

  it('calls Namecheap again when the address changes', async () => {
    const { ddns, urls, replies } = await setup()
    replies.push(
      { status: 200, text: '203.0.113.7' },
      { status: 200, text: OK_XML },
      { status: 200, text: '203.0.113.8' },
      { status: 200, text: OK_XML },
    )
    await ddns.checkOnce()
    expect(await ddns.checkOnce()).toBe('updated')
    expect(new URL(urls[3] ?? '').searchParams.get('ip')).toBe('203.0.113.8')
  })

  it('uses the address service from the settings', async () => {
    const { ddns, urls, replies } = await setup({ ipService: 'https://ip.example.com/plain' })
    replies.push({ status: 200, text: 'junk' })
    await ddns.checkOnce()
    expect(urls).toEqual(['https://ip.example.com/plain'])
  })

  it('fails without touching Namecheap when the address service fails or answers oddly', async () => {
    const { ddns, urls, replies, logs } = await setup()
    replies.push(new Error('offline'), { status: 503, text: '' }, { status: 200, text: '10.0.0.5' })
    expect(await ddns.checkOnce()).toBe('failed')
    expect(await ddns.checkOnce()).toBe('failed')
    expect(await ddns.checkOnce()).toBe('failed')
    expect(urls).toHaveLength(3)
    expect(logs).toEqual([
      'ddns.failed {"step":"address","reason":"the address service could not be reached"}',
      'ddns.failed {"step":"address","reason":"the address service answered 503"}',
      'ddns.failed {"step":"address","reason":"the address service did not give a public IPv4 address"}',
    ])
  })

  it('reports a Namecheap error without the password or the URL, and tries again next time', async () => {
    const { ddns, replies, logs, dir } = await setup()
    replies.push(
      { status: 200, text: '203.0.113.7' },
      {
        status: 200,
        text: '<ErrCount>1</ErrCount><errors><Err1>Passwords do not match</Err1></errors>',
      },
    )
    expect(await ddns.checkOnce()).toBe('failed')
    expect(logs).toEqual(['ddns.failed {"step":"update","reason":"Passwords do not match"}'])
    expect(logs.join()).not.toContain(PASSWORD)
    expect(logs.join()).not.toContain('park-your-domain')
    await expect(readFile(join(dir, 'ddns-state.json'))).rejects.toThrow()
  })

  it('reports an unreachable or failing Namecheap without any detail from the error', async () => {
    const { ddns, replies, logs } = await setup()
    replies.push(
      { status: 200, text: '203.0.113.7' },
      new Error(`connect failed for https://x/?password=${PASSWORD}`),
      { status: 200, text: '203.0.113.7' },
      { status: 502, text: 'bad gateway' },
    )
    await ddns.checkOnce()
    await ddns.checkOnce()
    expect(logs).toEqual([
      'ddns.failed {"step":"update","reason":"Namecheap could not be reached"}',
      'ddns.failed {"step":"update","reason":"Namecheap answered 502"}',
    ])
    expect(logs.join()).not.toContain(PASSWORD)
  })

  it('logs a repeated failure once, and again after a success in between', async () => {
    const { ddns, replies, logs } = await setup()
    replies.push(new Error('x'), new Error('x'), { status: 200, text: '203.0.113.7' })
    await ddns.checkOnce()
    await ddns.checkOnce()
    expect(logs).toHaveLength(1)
    replies.push({ status: 200, text: OK_XML }, new Error('x'))
    await ddns.checkOnce()
    await ddns.checkOnce()
    expect(logs).toHaveLength(3)
  })

  it('does not stop on a broken state file', async () => {
    const { ddns, replies, dir } = await setup()
    await writeFile(join(dir, 'ddns-state.json'), 'garbage', { mode: 0o600 })
    replies.push({ status: 200, text: '203.0.113.7' }, { status: 200, text: OK_XML })
    expect(await ddns.checkOnce()).toBe('updated')
    await writeFile(join(dir, 'ddns-state.json'), '{"ip": 5}', { mode: 0o600 })
    replies.push({ status: 200, text: '203.0.113.7' }, { status: 200, text: OK_XML })
    expect(await ddns.checkOnce()).toBe('updated')
  })

  it('never throws, even when the settings are broken', async () => {
    const { ddns, dir, logs } = await setup()
    await writeFile(join(dir, 'turn.json'), 'garbage')
    expect(await ddns.checkOnce()).toBe('failed')
    expect(logs[0]).toContain('"step":"settings"')
  })
})

describe('start', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

  it('checks soon after start and then every five minutes, until stopped', async () => {
    const { ddns, timers, replies, urls } = await setup()
    replies.push({ status: 200, text: 'junk' }, { status: 200, text: 'junk' })
    const stop = ddns.start()
    timers.advance(9_000)
    await settle()
    expect(urls).toHaveLength(0)
    timers.advance(1_000)
    await vi.waitFor(() => expect(urls).toHaveLength(1))
    timers.advance(CHECK_MS)
    await vi.waitFor(() => expect(urls).toHaveLength(2))
    stop()
    timers.advance(CHECK_MS * 3)
    await settle()
    expect(urls).toHaveLength(2)
  })

  it('skips a tick while the last check is still running', async () => {
    const { timers, dir } = await setup()
    const release: (() => void)[] = []
    let calls = 0
    const slow = createDdns({
      dir,
      timers,
      log: () => undefined,
      gateway: async () => HOME,
      fetchText: () => {
        calls++
        return new Promise((resolve) => release.push(() => resolve({ status: 500, text: '' })))
      },
    })
    const stop = slow.start()
    timers.advance(10_000)
    await vi.waitFor(() => expect(calls).toBe(1))
    timers.advance(CHECK_MS)
    await settle()
    expect(calls).toBe(1)
    release[0]?.()
    await settle()
    timers.advance(CHECK_MS)
    await vi.waitFor(() => expect(calls).toBe(2))
    stop()
  })
})
