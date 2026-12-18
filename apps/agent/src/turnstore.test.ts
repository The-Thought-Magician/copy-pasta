import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import {
  clearTurnFiles,
  ensureTurnSecret,
  loadTurn,
  readDdnsPassword,
  readTurnSecret,
  saveTurn,
  splitName,
  storeDdnsPassword,
} from './turnstore.ts'

describe('splitName', () => {
  it('takes the first label as the host and the rest as the domain', () => {
    expect(splitName('Turn.Example.com')).toEqual({
      name: 'turn.example.com',
      host: 'turn',
      domain: 'example.com',
    })
    expect(splitName('turn.example.co.uk')).toEqual({
      name: 'turn.example.co.uk',
      host: 'turn',
      domain: 'example.co.uk',
    })
  })

  it('takes the domain when it is given, so a deeper host works', () => {
    expect(splitName('a.b.example.com', 'example.com')).toEqual({
      name: 'a.b.example.com',
      host: 'a.b',
      domain: 'example.com',
    })
    expect(splitName('turn.example.com', 'EXAMPLE.com').host).toBe('turn')
  })

  it.each([
    ['', undefined],
    ['example.com', undefined],
    ['localhost', undefined],
    ['turn.example.com', 'other.org'],
    ['example.com', 'example.com'],
    ['turn.example.com', 'bad domain'],
    ['bad name.example.com', undefined],
    ["turn.example.com'; calc", undefined],
    ['turn_x.example.com', undefined],
    ['1.2.3.4', undefined],
    [`${'a'.repeat(64)}.example.com`, undefined],
  ])('refuses %j with domain %j', (name, domain) => {
    expect(() => splitName(name, domain)).toThrow()
  })
})

describe('the TURN files', () => {
  const config = {
    name: 'turn.example.com',
    host: 'turn',
    domain: 'example.com',
    relayPorts: '40000-40039',
  }

  it('saves and loads the settings, 0600, and says nothing is set up when missing', async () => {
    const dir = await scratchDir()
    expect(await loadTurn(dir)).toBeUndefined()
    await saveTurn(dir, config)
    expect(await loadTurn(dir)).toEqual(config)
    expect((await stat(join(dir, 'turn.json'))).mode & 0o777).toBe(0o600)
    await saveTurn(dir, {
      ...config,
      ipService: 'https://ip.example.com/',
      homeGateway: 'AA-BB-CC-00-11-22',
    })
    expect((await loadTurn(dir))?.ipService).toBe('https://ip.example.com/')
    expect((await loadTurn(dir))?.homeGateway).toBe('AA-BB-CC-00-11-22')
  })

  it('refuses settings that were edited into something odd', async () => {
    const dir = await scratchDir()
    for (const bad of [
      { ...config, relayPorts: 'x' },
      { ...config, ipService: 'http://ip.example.com/' },
      { ...config, ipService: 'not a url' },
      { ...config, homeGateway: 'aa-bb-cc-00-11-22' },
      { ...config, homeGateway: 'AA-BB-CC-00-11' },
      { ...config, extra: 1 },
      { ...config, name: 'bad name' },
    ]) {
      await writeFile(join(dir, 'turn.json'), JSON.stringify(bad), { mode: 0o600 })
      await expect(loadTurn(dir)).rejects.toThrow('turn.json')
    }
    await writeFile(join(dir, 'turn.json'), 'not json', { mode: 0o600 })
    await expect(loadTurn(dir)).rejects.toThrow('not valid JSON')
  })

  it('makes the secret once and keeps it, only the owner can read it', async () => {
    const dir = await scratchDir()
    expect(await readTurnSecret(dir)).toBeUndefined()
    const first = await ensureTurnSecret(dir)
    expect(first).toMatch(/^[A-Za-z0-9_-]{64}$/)
    expect(await ensureTurnSecret(dir)).toBe(first)
    expect(await readTurnSecret(dir)).toBe(first)
    expect((await stat(join(dir, 'turn-secret'))).mode & 0o777).toBe(0o600)
  })

  it('refuses a secret file other users can read, or one that is too short', async () => {
    const dir = await scratchDir()
    await writeFile(join(dir, 'turn-secret'), 'short', { mode: 0o600 })
    await expect(readTurnSecret(dir)).rejects.toThrow('too short')
    await writeFile(join(dir, 'turn-secret'), 'x'.repeat(64))
    await chmod(join(dir, 'turn-secret'), 0o644)
    await expect(readTurnSecret(dir)).rejects.toThrow('readable by group or others')
  })

  it('stores the dynamic DNS password 0600 and replaces an older one', async () => {
    const dir = await scratchDir()
    expect(await readDdnsPassword(dir)).toBeUndefined()
    await storeDdnsPassword(dir, 'abc12345def67890')
    await storeDdnsPassword(dir, 'zzz12345def67890\n')
    expect(await readDdnsPassword(dir)).toBe('zzz12345def67890')
    expect((await stat(join(dir, 'ddns-password'))).mode & 0o777).toBe(0o600)
    await writeFile(join(dir, 'ddns-password'), '  \n', { mode: 0o600 })
    expect(await readDdnsPassword(dir)).toBeUndefined()
  })

  it('does not hide a file that cannot be removed', async () => {
    const dir = await scratchDir()
    await mkdir(join(dir, 'turn.json'))
    await expect(clearTurnFiles(dir)).rejects.toThrow()
  })

  it('removes every TURN file and does not mind missing ones', async () => {
    const dir = await scratchDir()
    await mkdir(dir, { recursive: true })
    await saveTurn(dir, config)
    await ensureTurnSecret(dir)
    await storeDdnsPassword(dir, 'abc12345def67890')
    await writeFile(join(dir, 'ddns-state.json'), '{}')
    await clearTurnFiles(dir)
    await clearTurnFiles(dir)
    for (const name of ['turn.json', 'turn-secret', 'ddns-password', 'ddns-state.json']) {
      await expect(readFile(join(dir, name))).rejects.toThrow()
    }
  })
})
