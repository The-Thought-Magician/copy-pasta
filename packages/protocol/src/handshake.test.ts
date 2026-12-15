import { describe, expect, it } from 'vitest'
import { fromBase64Url, lengthPrefixed, randomBytes, sha256, toBase64Url, utf8 } from './bytes.ts'
import { ProtocolError } from './errors.ts'
import {
  answerHello,
  type HelloMessage,
  parseHello,
  startPhone,
  unlockChallenge,
  type WelcomeMessage,
} from './handshake.ts'
import { generateEphemeral, generateIdentity, signData } from './keys.ts'

const deviceId = 'phone_1-A'

async function parties() {
  return { agent: await generateIdentity(), phone: await generateIdentity() }
}

function wire<T>(message: T): T {
  return JSON.parse(JSON.stringify(message)) as T
}

async function run() {
  const { agent, phone } = await parties()
  const p = await startPhone(phone, agent.publicKey, deviceId)
  const a = await answerHello(agent, phone.publicKey, wire(p.hello))
  const done = await p.finish(wire(a.welcome))
  const agentSide = await a.finish(wire(done.message))
  return { agent, phone, p, a, done, agentSide }
}

function transcriptOf(parts: {
  deviceId: string
  agentKey: Uint8Array
  deviceKey: Uint8Array
  phoneEph: Uint8Array
  agentEph: Uint8Array
  phoneNonce: Uint8Array
  agentNonce: Uint8Array
}): Promise<Uint8Array<ArrayBuffer>> {
  return sha256(
    lengthPrefixed(
      utf8('copypasta handshake v1'),
      utf8(parts.deviceId),
      parts.agentKey,
      parts.deviceKey,
      parts.phoneEph,
      parts.agentEph,
      parts.phoneNonce,
      parts.agentNonce,
    ),
  )
}

function flip(text: string): string {
  const bytes = fromBase64Url(text)
  bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1
  return toBase64Url(bytes)
}

async function forgedWelcome(
  hello: HelloMessage,
  agent: Awaited<ReturnType<typeof generateIdentity>>,
  phoneKey: Uint8Array,
  eph: Uint8Array,
): Promise<WelcomeMessage> {
  const nonce = randomBytes(32)
  const transcript = await transcriptOf({
    deviceId: hello.deviceId,
    agentKey: agent.publicKey,
    deviceKey: phoneKey,
    phoneEph: fromBase64Url(hello.eph),
    agentEph: eph,
    phoneNonce: fromBase64Url(hello.nonce),
    agentNonce: nonce,
  })
  const sig = await signData(agent.privateKey, lengthPrefixed(utf8('agent'), transcript))
  return { t: 'welcome', eph: toBase64Url(eph), nonce: toBase64Url(nonce), sig: toBase64Url(sig) }
}

describe('a successful handshake', () => {
  it('uses the message shapes from the contract', async () => {
    const { p, a, done } = await run()
    expect(Object.keys(p.hello).sort()).toEqual(['deviceId', 'eph', 'nonce', 't', 'v'])
    expect(p.hello.t).toBe('hello')
    expect(p.hello.v).toBe(1)
    expect(p.hello.deviceId).toBe(deviceId)
    expect(fromBase64Url(p.hello.eph)).toHaveLength(65)
    expect(fromBase64Url(p.hello.nonce)).toHaveLength(32)
    expect(Object.keys(a.welcome).sort()).toEqual(['eph', 'nonce', 'sig', 't'])
    expect(a.welcome.t).toBe('welcome')
    expect(fromBase64Url(a.welcome.eph)).toHaveLength(65)
    expect(fromBase64Url(a.welcome.nonce)).toHaveLength(32)
    expect(fromBase64Url(a.welcome.sig)).toHaveLength(64)
    expect(Object.keys(done.message).sort()).toEqual(['sig', 't'])
    expect(done.message.t).toBe('finish')
    expect(fromBase64Url(done.message.sig)).toHaveLength(64)
  })

  it('gives both sides the same transcript, matching the contract formula', async () => {
    const { agent, phone, p, a, done, agentSide } = await run()
    expect(done.transcript).toHaveLength(32)
    expect(done.transcript).toEqual(agentSide.transcript)
    const expected = await transcriptOf({
      deviceId,
      agentKey: agent.publicKey,
      deviceKey: phone.publicKey,
      phoneEph: fromBase64Url(p.hello.eph),
      agentEph: fromBase64Url(a.welcome.eph),
      phoneNonce: fromBase64Url(p.hello.nonce),
      agentNonce: fromBase64Url(a.welcome.nonce),
    })
    expect(done.transcript).toEqual(expected)
  })

  it('signs the role together with the transcript', async () => {
    const { agent, phone, p, a, done } = await run()
    const verify = async (key: Uint8Array, role: string, sig: string) =>
      crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        await crypto.subtle.importKey(
          'raw',
          new Uint8Array(key),
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['verify'],
        ),
        fromBase64Url(sig),
        lengthPrefixed(utf8(role), done.transcript),
      )
    expect(await verify(agent.publicKey, 'agent', a.welcome.sig)).toBe(true)
    expect(await verify(phone.publicKey, 'phone', done.message.sig)).toBe(true)
    expect(await verify(agent.publicKey, 'phone', a.welcome.sig)).toBe(false)
    expect(p.hello.deviceId).toBe(deviceId)
  })

  it('opens a channel in each direction', async () => {
    const { done, agentSide } = await run()
    const toAgent = await done.channel.seal(utf8('phone says hi'))
    expect(await agentSide.channel.open(toAgent)).toEqual(utf8('phone says hi'))
    const toPhone = await agentSide.channel.seal(utf8('agent says hi'))
    expect(await done.channel.open(toPhone)).toEqual(utf8('agent says hi'))
  })

  it('keeps a separate key per direction', async () => {
    const { done, agentSide } = await run()
    const mine = await done.channel.seal(utf8('x'))
    await expect(done.channel.open(mine)).rejects.toThrow(ProtocolError)
    const theirs = await agentSide.channel.seal(utf8('y'))
    await expect(agentSide.channel.open(theirs)).rejects.toThrow(ProtocolError)
  })

  it('works with non-extractable identity keys', async () => {
    const { agent, phone } = await parties()
    expect(phone.privateKey.extractable).toBe(false)
    expect(agent.privateKey.extractable).toBe(false)
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    await a.finish((await p.finish(a.welcome)).message)
  })

  it('gives every handshake fresh keys, nonces and transcript', async () => {
    const one = await run()
    const two = await run()
    expect(one.done.transcript).not.toEqual(two.done.transcript)
    const frame = await one.done.channel.seal(utf8('x'))
    await expect(two.agentSide.channel.open(frame)).rejects.toThrow(ProtocolError)
  })

  it('runs again with the same keys and gets a different session', async () => {
    const { agent, phone } = await parties()
    const transcripts: Uint8Array[] = []
    for (let i = 0; i < 2; i++) {
      const p = await startPhone(phone, agent.publicKey, deviceId)
      const a = await answerHello(agent, phone.publicKey, p.hello)
      const done = await p.finish(a.welcome)
      await a.finish(done.message)
      transcripts.push(done.transcript)
    }
    expect(transcripts[0]).not.toEqual(transcripts[1])
  })
})

describe('wrong keys', () => {
  it('fails when the phone pins a different agent key', async () => {
    const { agent, phone } = await parties()
    const impostor = await generateIdentity()
    const p = await startPhone(phone, impostor.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    await expect(p.finish(a.welcome)).rejects.toThrow(ProtocolError)
  })

  it('fails when an impostor agent answers', async () => {
    const { agent, phone } = await parties()
    const impostor = await generateIdentity()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(impostor, phone.publicKey, p.hello)
    await expect(p.finish(a.welcome)).rejects.toThrow(ProtocolError)
  })

  it('fails when the agent expects a different device key', async () => {
    const { agent, phone } = await parties()
    const other = await generateIdentity()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, other.publicKey, p.hello)
    await expect(p.finish(a.welcome)).rejects.toThrow(ProtocolError)
  })

  it('fails when a phone with another key signs the right transcript', async () => {
    const { agent, phone } = await parties()
    const impostor = await generateIdentity()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    const transcript = await transcriptOf({
      deviceId,
      agentKey: agent.publicKey,
      deviceKey: phone.publicKey,
      phoneEph: fromBase64Url(p.hello.eph),
      agentEph: fromBase64Url(a.welcome.eph),
      phoneNonce: fromBase64Url(p.hello.nonce),
      agentNonce: fromBase64Url(a.welcome.nonce),
    })
    const sig = await signData(impostor.privateKey, lengthPrefixed(utf8('phone'), transcript))
    await expect(a.finish({ t: 'finish', sig: toBase64Url(sig) })).rejects.toThrow(ProtocolError)
  })

  it('fails when a phone with another key starts the handshake', async () => {
    const { agent, phone } = await parties()
    const impostor = await generateIdentity()
    const p = await startPhone(impostor, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    await expect(p.finish(a.welcome)).rejects.toThrow(ProtocolError)
  })
})

describe('signature misuse', () => {
  it('rejects the agent signature used as the phone signature', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    await expect(a.finish({ t: 'finish', sig: a.welcome.sig })).rejects.toThrow(ProtocolError)
  })

  it('rejects the phone signature used as the agent signature', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    const real = await startPhone(phone, agent.publicKey, deviceId)
    const b = await answerHello(agent, phone.publicKey, real.hello)
    const done = await real.finish(b.welcome)
    await expect(p.finish({ ...a.welcome, sig: done.message.sig })).rejects.toThrow(ProtocolError)
  })

  it('rejects a signature that is swapped in from another handshake', async () => {
    const { agent, phone } = await parties()
    const first = await run()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    await expect(p.finish({ ...a.welcome, sig: first.a.welcome.sig })).rejects.toThrow(
      ProtocolError,
    )
    await expect(a.finish(first.done.message)).rejects.toThrow(ProtocolError)
  })

  it('rejects a replayed finish message for the same hello', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const first = await answerHello(agent, phone.publicKey, p.hello)
    const done = await p.finish(first.welcome)
    const replay = await answerHello(agent, phone.publicKey, p.hello)
    await expect(replay.finish(done.message)).rejects.toThrow(ProtocolError)
    await first.finish(done.message)
  })

  it('rejects a replayed welcome for a new hello', async () => {
    const { agent, phone } = await parties()
    const old = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, old.hello)
    const fresh = await startPhone(phone, agent.publicKey, deviceId)
    await expect(fresh.finish(a.welcome)).rejects.toThrow(ProtocolError)
  })

  it('rejects flipped bits in the signatures', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    await expect(p.finish({ ...a.welcome, sig: flip(a.welcome.sig) })).rejects.toThrow(
      ProtocolError,
    )
    const q = await startPhone(phone, agent.publicKey, deviceId)
    const b = await answerHello(agent, phone.publicKey, q.hello)
    const done = await q.finish(b.welcome)
    await expect(b.finish({ ...done.message, sig: flip(done.message.sig) })).rejects.toThrow(
      ProtocolError,
    )
  })
})

describe('tampering in transit', () => {
  it('breaks the handshake when the hello changes after the phone made it', async () => {
    const { agent, phone } = await parties()
    const other = await generateEphemeral()
    for (const change of [
      (h: HelloMessage): HelloMessage => ({ ...h, nonce: flip(h.nonce) }),
      (h: HelloMessage): HelloMessage => ({ ...h, eph: toBase64Url(other.publicKey) }),
      (h: HelloMessage): HelloMessage => ({ ...h, deviceId: 'other_device' }),
    ]) {
      const p = await startPhone(phone, agent.publicKey, deviceId)
      const a = await answerHello(agent, phone.publicKey, change(p.hello))
      await expect(p.finish(a.welcome)).rejects.toThrow(ProtocolError)
    }
  })

  it('breaks the handshake when the welcome changes', async () => {
    const { agent, phone } = await parties()
    const other = await generateEphemeral()
    for (const change of [
      (w: WelcomeMessage): WelcomeMessage => ({ ...w, nonce: flip(w.nonce) }),
      (w: WelcomeMessage): WelcomeMessage => ({ ...w, eph: toBase64Url(other.publicKey) }),
    ]) {
      const p = await startPhone(phone, agent.publicKey, deviceId)
      const a = await answerHello(agent, phone.publicKey, p.hello)
      await expect(p.finish(change(a.welcome))).rejects.toThrow(ProtocolError)
    }
  })
})

describe('invalid curve points', () => {
  const offCurve = (() => {
    const point = new Uint8Array(65).fill(1)
    point[0] = 4
    return point
  })()

  it('are refused in a hello', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const compressed = new Uint8Array(33)
    compressed[0] = 2
    for (const eph of [offCurve, new Uint8Array(65), compressed]) {
      await expect(
        answerHello(agent, phone.publicKey, { ...p.hello, eph: toBase64Url(eph) }),
      ).rejects.toThrow(ProtocolError)
    }
  })

  it('are refused in a welcome even when the agent signed them', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const welcome = await forgedWelcome(p.hello, agent, phone.publicKey, offCurve)
    await expect(p.finish(welcome)).rejects.toThrow(ProtocolError)
  })

  it('are refused as keys for the parties', async () => {
    const { agent, phone } = await parties()
    await expect(startPhone(phone, offCurve, deviceId)).rejects.toThrow(ProtocolError)
    const p = await startPhone(phone, agent.publicKey, deviceId)
    await expect(answerHello(agent, offCurve, p.hello)).rejects.toThrow(ProtocolError)
  })

  it('accept the same forged welcome when the point is valid', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const eph = await generateEphemeral()
    const welcome = await forgedWelcome(p.hello, agent, phone.publicKey, eph.publicKey)
    const done = await p.finish(welcome)
    expect(done.transcript).toHaveLength(32)
  })
})

describe('finish', () => {
  it('can be called only once on the phone', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    await p.finish(a.welcome)
    await expect(p.finish(a.welcome)).rejects.toThrow(ProtocolError)
  })

  it('can be called only once on the agent', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    const done = await p.finish(a.welcome)
    await a.finish(done.message)
    await expect(a.finish(done.message)).rejects.toThrow(ProtocolError)
  })

  it('stays used after a failure', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    await expect(p.finish({ ...a.welcome, sig: flip(a.welcome.sig) })).rejects.toThrow(
      ProtocolError,
    )
    await expect(p.finish(a.welcome)).rejects.toThrow(ProtocolError)
    await expect(a.finish({ t: 'finish', sig: a.welcome.sig })).rejects.toThrow(ProtocolError)
    await expect(a.finish({ t: 'finish', sig: a.welcome.sig })).rejects.toThrow(ProtocolError)
  })

  it('lets only one of two simultaneous calls through', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    const results = await Promise.allSettled([p.finish(a.welcome), p.finish(a.welcome)])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
  })
})

describe('input validation', () => {
  it('parseHello returns a checked hello', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    expect(parseHello(wire(p.hello))).toEqual(p.hello)
  })

  it('rejects malformed hellos', async () => {
    const { agent, phone } = await parties()
    const good = (await startPhone(phone, agent.publicKey, deviceId)).hello
    const bad: unknown[] = [
      null,
      'hello',
      [],
      {},
      { ...good, t: 'welcome' },
      { ...good, v: 2 },
      { ...good, v: undefined },
      { ...good, extra: true },
      { ...good, deviceId: '' },
      { ...good, deviceId: 'a b' },
      { ...good, deviceId: 'x'.repeat(65) },
      { ...good, eph: toBase64Url(new Uint8Array(64)) },
      { ...good, nonce: toBase64Url(new Uint8Array(31)) },
      { ...good, nonce: `${good.nonce}=` },
    ]
    for (const hello of bad) {
      expect(() => parseHello(hello)).toThrow(ProtocolError)
      await expect(answerHello(agent, phone.publicKey, hello)).rejects.toThrow(ProtocolError)
    }
  })

  it('rejects malformed welcomes and finishes', async () => {
    const { agent, phone } = await parties()
    const p = await startPhone(phone, agent.publicKey, deviceId)
    const a = await answerHello(agent, phone.publicKey, p.hello)
    const badWelcomes: unknown[] = [
      null,
      {},
      { ...a.welcome, t: 'hello' },
      { ...a.welcome, extra: 1 },
      { ...a.welcome, sig: toBase64Url(new Uint8Array(63)) },
    ]
    for (const welcome of badWelcomes) {
      const fresh = await startPhone(phone, agent.publicKey, deviceId)
      await expect(fresh.finish(welcome)).rejects.toThrow(ProtocolError)
    }
    const badFinishes: unknown[] = [
      null,
      {},
      { t: 'finish' },
      { t: 'finish', sig: 'AAAA' },
      { t: 'finish', sig: a.welcome.sig, extra: 1 },
      { t: 'welcome', sig: a.welcome.sig },
    ]
    for (const message of badFinishes) {
      const b = await answerHello(agent, phone.publicKey, p.hello)
      await expect(b.finish(message)).rejects.toThrow(ProtocolError)
    }
  })

  it('rejects an invalid device id when starting', async () => {
    const { agent, phone } = await parties()
    for (const id of ['', 'a b', 'x'.repeat(65), 'é']) {
      await expect(startPhone(phone, agent.publicKey, id)).rejects.toThrow(ProtocolError)
    }
  })
})

describe('unlockChallenge', () => {
  it('is SHA-256 over the label and the transcript', async () => {
    const { done } = await run()
    const expected = await sha256(lengthPrefixed(utf8('copypasta unlock v1'), done.transcript))
    expect(await unlockChallenge(done.transcript)).toEqual(expected)
    const other = await run()
    expect(await unlockChallenge(other.done.transcript)).not.toEqual(expected)
  })
})
