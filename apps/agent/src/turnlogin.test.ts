import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { ownTurn, ownTurnUrls, turnServer } from './turnlogin.ts'
import { saveTurn } from './turnstore.ts'

const settings = {
  name: 'turn.example.com',
  host: 'turn',
  domain: 'example.com',
  relayPorts: '49160-49199',
}

describe('turnServer', () => {
  it('makes the login the home TURN server checks (the vector of apps/turn/creds_test.go)', () => {
    const own = { urls: ['turn:t.example.com'], secret: '0123456789abcdef0123' }
    expect(turnServer(own, 'phone', 1_800_000_000_000)).toEqual({
      urls: ['turn:t.example.com'],
      username: '1800000600:phone',
      credential: 'pCds8yoxxZ+JCxKKav+GvAZce28=',
    })
  })
})

describe('ownTurnUrls', () => {
  it('are the three addresses that the install instructions give Vercel', () => {
    expect(ownTurnUrls('turn.example.com')).toEqual([
      'turn:turn.example.com:3478?transport=udp',
      'turn:turn.example.com:3478?transport=tcp',
      'turns:turn.example.com:443?transport=tcp',
    ])
  })
})

describe('ownTurn', () => {
  it('is nothing without settings or without a secret, or with a secret that is too short', async () => {
    const dir = await scratchDir()
    expect(await ownTurn(dir)).toBeUndefined()
    await saveTurn(dir, settings)
    expect(await ownTurn(dir)).toBeUndefined()
    await writeFile(join(dir, 'turn-secret'), 'short\n', { mode: 0o600 })
    expect(await ownTurn(dir)).toBeUndefined()
  })

  it('reads the name and the secret', async () => {
    const dir = await scratchDir()
    await saveTurn(dir, settings)
    await writeFile(join(dir, 'turn-secret'), '0123456789abcdef0123\n', { mode: 0o600 })
    expect(await ownTurn(dir)).toEqual({
      urls: ownTurnUrls('turn.example.com'),
      secret: '0123456789abcdef0123',
    })
  })
})
