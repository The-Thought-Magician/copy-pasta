import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { concat, fromUtf8, randomId, toBase64Url, utf8 } from './bytes.ts'
import { isPath } from './desktop.ts'
import { ProtocolError } from './errors.ts'
import { assertion } from './fixtures.ts'
import {
  CHUNK_SIZE,
  MAX_FILE_SIZE,
  MAX_HISTORY,
  MAX_PLAINTEXT,
  MAX_PREVIEW,
  MAX_SCREEN_HEIGHT,
  MAX_SCREEN_PARTS,
  MAX_SCREEN_WIDTH,
  MAX_TEXT,
  MAX_TYPED,
  SCREEN_PART,
} from './limits.ts'
import {
  AgentMessage,
  type AgentMessage as AgentMessageType,
  decodeMessage,
  encodeMessage,
  FEATURES_HINT,
  type FileChunk,
  PhoneMessage,
  type PhoneMessage as PhoneMessageType,
  SYSTEM_HINT,
} from './messages.ts'

const id = randomId()
const sha = toBase64Url(new Uint8Array(32).fill(3))
const guid = '{0A1B2C3D-4E5F-6789-ABCD-EF0123456789}'
const textItem = {
  id: guid,
  kind: 'text',
  at: 1_700_000_000_000,
  preview: 'héllo',
  cut: false,
} as const
const imageItem = { id: guid, kind: 'image', at: 0, preview: '', cut: false } as const

const phoneSamples: PhoneMessageType[] = [
  { t: 'unlock', assertion },
  { t: 'lock' },
  { t: 'clip.set', re: 'r1', text: 'héllo', secret: false },
  { t: 'clip.get', re: 'r2' },
  { t: 'clip.history', re: 'r2' },
  { t: 'clip.item', re: 'r2', id: guid },
  { t: 'term.open', re: 'r3', shell: 'zsh', cols: 80, rows: 24 },
  { t: 'term.open', re: 'r3', shell: 'powershell', cols: 80, rows: 24 },
  { t: 'term.attach', re: 'r4', id, cols: 120, rows: 40 },
  { t: 'term.input', id, data: 'ls\r' },
  { t: 'term.resize', id, cols: 100, rows: 30 },
  { t: 'term.detach', id },
  { t: 'term.typed', id, length: 7 },
  { t: 'term.kill', id },
  { t: 'power', re: 'r5', action: 'shutdown' },
  { t: 'power', re: 'r5', action: 'restart' },
  { t: 'power', re: 'r5', action: 'sleep' },
  { t: 'power', re: 'r5', action: 'hibernate' },
  { t: 'power', re: 'r5', action: 'lock' },
  { t: 'term.read', re: 'r7', id },
  { t: 'term.line', re: 'r7', id, row: 0 },
  { t: 'term.line', re: 'r7', id, row: 299 },
  { t: 'sys.get', re: 'r6' },
  { t: 'features.get', re: 'r7' },
  { t: 'status.get', re: 'r8' },
  { t: 'link.open', re: 'r9', url: 'https://example.com/a?b=1&c=2' },
  { t: 'dev.get', re: 'r10' },
  { t: 'dev.disconnect', re: 'r10', id: 'dev-1' },
  { t: 'dev.remove', re: 'r10', id: 'dev-1' },
  { t: 'term.who', re: 'r10' },
  { t: 'activity.get', re: 'r10' },
  { t: 'activity.get', re: 'r10', device: 'dev-1' },
  { t: 'screen.get', re: 'r10' },
  { t: 'input.mouse', re: 'r11', action: 'click', x: 0, y: 5 },
  { t: 'input.mouse', re: 'r11', action: 'right', x: 1599, y: 8191 },
  { t: 'input.mouse', re: 'r11', action: 'double', x: 10, y: 10 },
  { t: 'input.mouse', re: 'r11', action: 'move', x: 10, y: 10 },
  { t: 'input.click', re: 'r11', action: 'right', x: 3, y: 4, mods: ['shift', 'ctrl'] },
  { t: 'input.click', re: 'r11', action: 'click', x: 3, y: 4, mods: [] },
  { t: 'input.drag', re: 'r12', x: 1, y: 2, toX: 300, toY: 400 },
  { t: 'input.scroll', re: 'r13', x: 1, y: 2, steps: -3 },
  { t: 'input.scroll', re: 'r13', x: 1, y: 2, steps: 20 },
  { t: 'input.text', re: 'r14', text: 'Grüße + ^ % ~ { } 🎉\n' },
  { t: 'input.keys', re: 'r15', key: 'c', mods: ['ctrl'] },
  { t: 'input.keys', re: 'r15', key: 'esc', mods: ['ctrl', 'shift'] },
  { t: 'input.keys', re: 'r15', key: 'f12', mods: [] },
  { t: 'open.path', re: 'r16', path: 'C:\\Users\\me\\My Files' },
  { t: 'open.path', re: 'r16', path: 'D:/data' },
  { t: 'open.path', re: 'r16', path: '/home/me/docs' },
  { t: 'open.place', re: 'r17', place: 'documents' },
  { t: 'open.place', re: 'r17', place: 'home' },
  { t: 'desk.unlock', re: 'r18' },
]

const agentSamples: AgentMessageType[] = [
  { t: 'state', unlocked: false, host: 'laptop', terms: [] },
  { t: 'state', unlocked: true, host: 'laptop', terms: [{ id, shell: 'zsh' }], token: 'a.b-c_d' },
  { t: 'ok', re: 'r1' },
  { t: 'error', code: 'denied', message: 'locked' },
  { t: 'error', code: 'denied', message: 'locked', re: 'r1' },
  { t: 'clip.value', text: 'abc', secret: true },
  { t: 'clip.value', text: 'abc', secret: false, re: 'r2' },
  { t: 'clip.list', re: 'r2', state: 'available', items: [textItem, imageItem] },
  { t: 'clip.list', re: 'r2', state: 'available', items: [] },
  { t: 'clip.list', re: 'r2', state: 'off', items: [] },
  { t: 'clip.list', re: 'r2', state: 'unsupported', items: [] },
  { t: 'clip.text', re: 'r2', text: 'a\r\nb 🎉' },
  { t: 'term.opened', re: 'r3', id },
  { t: 'term.output', id, data: '\u001b[0mhello' },
  { t: 'term.exit', id },
  { t: 'term.text', re: 'r7', text: 'a\n\nb 🎉' },
  { t: 'term.text', re: 'r7', text: '' },
  {
    t: 'sys.info',
    re: 'r6',
    os: 'linux',
    power: ['shutdown', 'restart', 'sleep', 'hibernate', 'lock'],
    shells: ['zsh'],
  },
  { t: 'sys.info', re: 'r6', os: 'darwin', power: ['sleep', 'lock'], shells: ['zsh'] },
  { t: 'sys.info', re: 'r6', os: 'wsl', power: [], shells: ['zsh', 'powershell'] },
  { t: 'features.info', re: 'r7', features: [] },
  { t: 'features.info', re: 'r7', features: ['status', 'link', 'screenshot.v2'] },
  { t: 'status.info', re: 'r8', uptime: 172800, battery: { percent: 34, charging: true } },
  { t: 'status.info', re: 'r8', uptime: 0, battery: null },
  {
    t: 'dev.list',
    re: 'r10',
    self: 'dev-1',
    devices: [
      {
        id: 'dev-1',
        name: 'My Pixel',
        online: true,
        unlocked: true,
        seen: 1_700_000_000_000,
        owner: true,
      },
      { id: 'dev-2', name: 'Old tablet', online: false, unlocked: false, seen: null, owner: false },
    ],
  },
  {
    t: 'term.owners',
    re: 'r10',
    owners: [
      { id, by: 'My Pixel' },
      { id, by: null },
    ],
  },
  {
    t: 'activity.list',
    re: 'r10',
    entries: [
      { at: 1_700_000_000_000, id: 'dev-1', name: 'My Pixel', action: 'clip.read', detail: '' },
      {
        at: 1_700_000_000_001,
        id: 'dev-1',
        name: 'My Pixel',
        action: 'file.sent',
        detail: '2.0 KB',
      },
    ],
  },
  { t: 'screen.part', shot: 'r10', index: 0, data: toBase64Url(new Uint8Array([255, 216, 255])) },
  {
    t: 'screen.image',
    re: 'r10',
    parts: 1,
    bytes: 3,
    width: 1600,
    height: 900,
    left: -1920,
    top: 0,
    desktopWidth: 3840,
    desktopHeight: 1080,
  },
]

const fileSamples = [
  { t: 'file.offer', id, name: 'a.txt', size: 12, sha256: sha },
  { t: 'file.ack', id, offset: 0 },
  { t: 'file.done', id },
  { t: 'file.cancel', id, reason: 'hash' },
] as const

const chunk: FileChunk = { t: 'file.chunk', id, offset: 262144, data: new Uint8Array([1, 2, 3]) }

function json(value: unknown): Uint8Array {
  return concat(new Uint8Array([0]), utf8(JSON.stringify(value)))
}

describe('system hint', () => {
  it('is an ok message that a phone without system support already accepts', () => {
    expect(SYSTEM_HINT).toEqual({ t: 'ok', re: 'cp-system' })
    expect(Object.keys(SYSTEM_HINT)).toEqual(['t', 're'])
    expect(decodeMessage(encodeMessage(SYSTEM_HINT), 'agent')).toEqual(SYSTEM_HINT)
  })

  it('has the shape of the ok message of earlier versions', () => {
    const old = z.strictObject({
      t: z.literal('ok'),
      re: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    })
    expect(old.safeParse(SYSTEM_HINT).success).toBe(true)
  })

  it('is not a phone message, so only the agent sends it', () => {
    expect(() => decodeMessage(encodeMessage(SYSTEM_HINT), 'phone')).toThrow(ProtocolError)
  })

  it.each([
    ['unknown os', { t: 'sys.info', re: 'r', os: 'windows', power: [], shells: ['zsh'] }],
    [
      'unknown power action',
      { t: 'sys.info', re: 'r', os: 'linux', power: ['reboot'], shells: [] },
    ],
    ['unknown shell', { t: 'sys.info', re: 'r', os: 'linux', power: [], shells: ['fish'] }],
    ['extra field', { t: 'sys.info', re: 'r', os: 'linux', power: [], shells: [], x: 1 }],
    ['no request id', { t: 'sys.info', os: 'linux', power: [], shells: [] }],
  ])('rejects sys.info with %s', (_name, message) => {
    expect(() => decodeMessage(json(message), 'agent')).toThrow(ProtocolError)
  })

  it('is not sent by phones', () => {
    const info = { t: 'sys.info', re: 'r', os: 'linux', power: [], shells: [] }
    expect(() => decodeMessage(json(info), 'phone')).toThrow(ProtocolError)
  })
})

describe('features hint', () => {
  it('is an ok message that a phone without features support already accepts', () => {
    expect(FEATURES_HINT).toEqual({ t: 'ok', re: 'cp-features' })
    expect(FEATURES_HINT.re).not.toBe(SYSTEM_HINT.re)
    expect(decodeMessage(encodeMessage(FEATURES_HINT), 'agent')).toEqual(FEATURES_HINT)
    const old = z.strictObject({
      t: z.literal('ok'),
      re: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    })
    expect(old.safeParse(FEATURES_HINT).success).toBe(true)
  })

  it('is not a phone message', () => {
    expect(() => decodeMessage(encodeMessage(FEATURES_HINT), 'phone')).toThrow(ProtocolError)
  })

  it('lets a feature name that this version does not know through', () => {
    const info = { t: 'features.info', re: 'r', features: ['notifications', 'approvals.v2'] }
    expect(decodeMessage(json(info), 'agent')).toEqual(info)
  })

  it.each([
    ['upper case name', { t: 'features.info', re: 'r', features: ['Status'] }],
    ['long name', { t: 'features.info', re: 'r', features: ['a'.repeat(33)] }],
    ['too many names', { t: 'features.info', re: 'r', features: Array(65).fill('a') }],
    ['extra field', { t: 'features.info', re: 'r', features: [], x: 1 }],
    [
      'battery over 100',
      { t: 'status.info', re: 'r', uptime: 1, battery: { percent: 101, charging: false } },
    ],
    ['negative uptime', { t: 'status.info', re: 'r', uptime: -1, battery: null }],
    ['fractional uptime', { t: 'status.info', re: 'r', uptime: 1.5, battery: null }],
    ['no battery field', { t: 'status.info', re: 'r', uptime: 1 }],
    [
      'battery extra field',
      { t: 'status.info', re: 'r', uptime: 1, battery: { percent: 1, charging: false, x: 1 } },
    ],
  ])('rejects %s', (_name, message) => {
    expect(() => decodeMessage(json(message), 'agent')).toThrow(ProtocolError)
  })

  it.each([
    ['file url', 'file:///etc/passwd'],
    ['credentials', 'https://user:pass@example.com/'],
    ['not a url', 'example.com'],
    ['too long', `https://example.com/${'a'.repeat(2048)}`],
  ])('rejects link.open with %s', (_name, url) => {
    expect(() => decodeMessage(json({ t: 'link.open', re: 'r', url }), 'phone')).toThrow(
      ProtocolError,
    )
  })

  it('hands the receiver the serialized form of a link', () => {
    const message = { t: 'link.open', re: 'r', url: 'HTTPS://Example.com/a b' }
    expect(decodeMessage(json(message), 'phone')).toEqual({
      ...message,
      url: 'https://example.com/a%20b',
    })
  })

  it('does not accept the agent-only messages from a phone', () => {
    const info = { t: 'status.info', re: 'r', uptime: 1, battery: null }
    expect(() => decodeMessage(json(info), 'phone')).toThrow(ProtocolError)
  })
})

describe('desktop messages', () => {
  it('knows a path when it sees one', () => {
    expect(isPath('C:\\a')).toBe(true)
    expect(isPath('\\\\a')).toBe(false)
    expect(isPath('/a\u0007')).toBe(false)
  })

  it.each([
    [
      'x past the picture',
      { t: 'input.mouse', re: 'r', action: 'click', x: MAX_SCREEN_WIDTH, y: 0 },
    ],
    [
      'y past the limit',
      { t: 'input.mouse', re: 'r', action: 'click', x: 0, y: MAX_SCREEN_HEIGHT },
    ],
    ['negative x', { t: 'input.mouse', re: 'r', action: 'click', x: -1, y: 0 }],
    ['fractional y', { t: 'input.mouse', re: 'r', action: 'click', x: 0, y: 1.5 }],
    ['unknown action', { t: 'input.mouse', re: 'r', action: 'middle', x: 0, y: 0 }],
    ['an extra field', { t: 'input.mouse', re: 'r', action: 'click', x: 0, y: 0, extra: 1 }],
    ['a click that is a move', { t: 'input.click', re: 'r', action: 'move', x: 0, y: 0, mods: [] }],
    [
      'a click with a repeated key',
      { t: 'input.click', re: 'r', action: 'click', x: 0, y: 0, mods: ['alt', 'alt'] },
    ],
    ['a click without keys listed', { t: 'input.click', re: 'r', action: 'click', x: 0, y: 0 }],
    ['drag target outside', { t: 'input.drag', re: 'r', x: 0, y: 0, toX: 5000, toY: 0 }],
    ['zero scroll', { t: 'input.scroll', re: 'r', x: 0, y: 0, steps: 0 }],
    ['scroll too far', { t: 'input.scroll', re: 'r', x: 0, y: 0, steps: 21 }],
    ['fractional scroll', { t: 'input.scroll', re: 'r', x: 0, y: 0, steps: 1.5 }],
    ['empty text', { t: 'input.text', re: 'r', text: '' }],
    ['text over 4 KiB', { t: 'input.text', re: 'r', text: 'a'.repeat(MAX_TYPED + 1) }],
    ['text over 4 KiB in bytes', { t: 'input.text', re: 'r', text: 'é'.repeat(MAX_TYPED / 2 + 1) }],
    ['an unknown key', { t: 'input.keys', re: 'r', key: 'printscreen', mods: [] }],
    ['a key in upper case', { t: 'input.keys', re: 'r', key: 'C', mods: [] }],
    ['an unknown modifier', { t: 'input.keys', re: 'r', key: 'c', mods: ['meta'] }],
    ['a repeated modifier', { t: 'input.keys', re: 'r', key: 'c', mods: ['ctrl', 'ctrl'] }],
    ['a network path', { t: 'open.path', re: 'r', path: '\\\\host\\share' }],
    ['a double slash path', { t: 'open.path', re: 'r', path: '//host/share' }],
    ['a relative path', { t: 'open.path', re: 'r', path: 'docs/a' }],
    ['a bare drive', { t: 'open.path', re: 'r', path: 'C:' }],
    ['a control character in a path', { t: 'open.path', re: 'r', path: '/home/a\nb' }],
    ['a path over 1024 characters', { t: 'open.path', re: 'r', path: `/${'a'.repeat(1024)}` }],
    ['an unknown place', { t: 'open.place', re: 'r', place: 'music' }],
    ['a PIN field on desk.unlock', { t: 'desk.unlock', re: 'r', pin: '1234' }],
    ['desk.unlock without re', { t: 'desk.unlock' }],
  ])('rejects %s', (_name, message) => {
    expect(() => decodeMessage(json(message), 'phone')).toThrow(ProtocolError)
  })

  it('accepts text of exactly 4 KiB and a path of exactly 1024 characters', () => {
    const text = 'é'.repeat(MAX_TYPED / 2)
    expect(decodeMessage(json({ t: 'input.text', re: 'r', text }), 'phone')).toMatchObject({ text })
    const path = `/${'a'.repeat(1023)}`
    expect(decodeMessage(json({ t: 'open.path', re: 'r', path }), 'phone')).toMatchObject({ path })
  })

  it('does not take the agent answers from a phone', () => {
    const part = { t: 'screen.part', shot: 'r', index: 0, data: 'AAAA' }
    expect(() => decodeMessage(json(part), 'phone')).toThrow(ProtocolError)
  })

  it.each([
    ['an empty part', { t: 'screen.part', shot: 'r', index: 0, data: '' }],
    ['text that is not base64url', { t: 'screen.part', shot: 'r', index: 0, data: '+/==' }],
    [
      'a part over the part size',
      { t: 'screen.part', shot: 'r', index: 0, data: toBase64Url(new Uint8Array(SCREEN_PART + 1)) },
    ],
    [
      'a part index past the limit',
      { t: 'screen.part', shot: 'r', index: MAX_SCREEN_PARTS, data: 'AAAA' },
    ],
    ['a part with a re', { t: 'screen.part', shot: 'r', index: 0, data: 'AAAA', re: 'r' }],
    [
      'zero parts',
      {
        t: 'screen.image',
        re: 'r',
        parts: 0,
        bytes: 1,
        width: 1,
        height: 1,
        left: 0,
        top: 0,
        desktopWidth: 1,
        desktopHeight: 1,
      },
    ],
    [
      'a picture wider than the limit',
      {
        t: 'screen.image',
        re: 'r',
        parts: 1,
        bytes: 1,
        width: 1601,
        height: 1,
        left: 0,
        top: 0,
        desktopWidth: 1,
        desktopHeight: 1,
      },
    ],
  ])('rejects %s', (_name, message) => {
    expect(() => decodeMessage(json(message), 'agent')).toThrow(ProtocolError)
  })

  it('fits a full part in one message', () => {
    const data = toBase64Url(new Uint8Array(SCREEN_PART).fill(7))
    const message = {
      t: 'screen.part',
      shot: 'a'.repeat(64),
      index: MAX_SCREEN_PARTS - 1,
      data,
    } as const
    const bytes = encodeMessage(message)
    expect(bytes.length).toBeLessThanOrEqual(MAX_PLAINTEXT)
    expect(decodeMessage(bytes, 'agent')).toEqual(message)
  })
})

describe('round trips', () => {
  it.each(phoneSamples)('phone message %j', (message) => {
    expect(decodeMessage(encodeMessage(message), 'phone')).toEqual(message)
  })

  it.each(agentSamples)('agent message %j', (message) => {
    expect(decodeMessage(encodeMessage(message), 'agent')).toEqual(message)
  })

  it.each(fileSamples)('file message %j in both directions', (message) => {
    expect(decodeMessage(encodeMessage(message), 'phone')).toEqual(message)
    expect(decodeMessage(encodeMessage(message), 'agent')).toEqual(message)
  })

  it('encodes JSON messages as kind 0 followed by JSON', () => {
    const bytes = encodeMessage({ t: 'lock' })
    expect(bytes[0]).toBe(0)
    expect(fromUtf8(bytes.subarray(1))).toBe('{"t":"lock"}')
  })

  it('encodes a chunk as kind 1, 16-byte id, 8-byte big-endian offset, data', () => {
    const bytes = encodeMessage(chunk)
    expect(bytes).toHaveLength(1 + 16 + 8 + 3)
    expect(bytes[0]).toBe(1)
    expect(toBase64Url(bytes.subarray(1, 17))).toBe(id)
    expect(bytes.subarray(17, 25)).toEqual(new Uint8Array([0, 0, 0, 0, 0, 4, 0, 0]))
    expect(bytes.subarray(25)).toEqual(new Uint8Array([1, 2, 3]))
    expect(decodeMessage(bytes, 'phone')).toEqual(chunk)
    expect(decodeMessage(bytes, 'agent')).toEqual(chunk)
  })

  it('keeps the decoded chunk independent of the input buffer', () => {
    const bytes = encodeMessage(chunk)
    const decoded = decodeMessage(bytes, 'agent')
    bytes.fill(0)
    expect(decoded).toEqual(chunk)
  })
})

describe('direction', () => {
  it.each(phoneSamples.filter((m) => m.t !== 'unlock'))('agent rejects phone message %j', (m) => {
    expect(() => decodeMessage(encodeMessage(m), 'agent')).toThrow(ProtocolError)
  })

  it('agent rejects a phone unlock', () => {
    expect(() =>
      decodeMessage(encodeMessage(phoneSamples[0] as PhoneMessageType), 'agent'),
    ).toThrow(ProtocolError)
  })

  it.each(agentSamples)('phone rejects agent message %j', (m) => {
    expect(() => decodeMessage(encodeMessage(m), 'phone')).toThrow(ProtocolError)
  })

  it('exposes one schema per direction', () => {
    expect(PhoneMessage.safeParse(phoneSamples[1]).success).toBe(true)
    expect(PhoneMessage.safeParse(agentSamples[2]).success).toBe(false)
    expect(AgentMessage.safeParse(agentSamples[2]).success).toBe(true)
    expect(AgentMessage.safeParse(phoneSamples[1]).success).toBe(false)
    expect(PhoneMessage.safeParse(fileSamples[0]).success).toBe(true)
    expect(AgentMessage.safeParse(fileSamples[0]).success).toBe(true)
  })
})

describe('strictness', () => {
  it('rejects unknown keys on every message', () => {
    for (const m of [...phoneSamples]) {
      expect(() => decodeMessage(json({ ...m, extra: 1 }), 'phone')).toThrow(ProtocolError)
    }
    for (const m of [...agentSamples]) {
      expect(() => decodeMessage(json({ ...m, extra: 1 }), 'agent')).toThrow(ProtocolError)
    }
    for (const m of fileSamples) {
      expect(() => decodeMessage(json({ ...m, extra: 1 }), 'agent')).toThrow(ProtocolError)
    }
  })

  it('rejects unknown types and missing or non-string types', () => {
    for (const bad of [{ t: 'rm' }, { t: 5 }, {}, { lock: true }, { t: 'file.chunk', id }]) {
      expect(() => decodeMessage(json(bad), 'phone')).toThrow(ProtocolError)
      expect(() => decodeMessage(json(bad), 'agent')).toThrow(ProtocolError)
    }
  })

  it('rejects JSON that is not an object', () => {
    for (const bad of ['[]', 'null', '"lock"', '5', 'true']) {
      expect(() => decodeMessage(concat(new Uint8Array([0]), utf8(bad)), 'phone')).toThrow(
        ProtocolError,
      )
    }
  })

  it('rejects wrong types, missing fields and unknown enum values', () => {
    const bad: unknown[] = [
      { t: 'clip.set', re: 'r', text: 5, secret: false },
      { t: 'clip.set', re: 'r', text: 'x' },
      { t: 'clip.set', re: 'r', text: 'x', secret: 'no' },
      { t: 'clip.get' },
      { t: 'clip.history' },
      { t: 'clip.history', re: 'r', extra: 1 },
      { t: 'clip.item', re: 'r' },
      { t: 'clip.item', re: 'r', id },
      { t: 'clip.item', re: 'r', id: guid.slice(1, -1) },
      { t: 'clip.item', re: 'r', id: `${guid}'; calc` },
      { t: 'term.open', re: 'r', shell: 'bash', cols: 80, rows: 24 },
      { t: 'term.open', re: 'r', shell: 'zsh', cols: '80', rows: 24 },
      { t: 'term.open', re: 'r', shell: 'zsh', cols: 80.5, rows: 24 },
      { t: 'term.input', id: 'short', data: 'x' },
      { t: 'term.input', id: `${id}A`, data: 'x' },
      { t: 'term.kill', id: `${id.slice(0, 21)}B` },
      { t: 'power', re: 'r', action: 'reboot' },
      { t: 'sys.get' },
      { t: 'sys.get', re: 'r', extra: 1 },
      { t: 'term.read', id },
      { t: 'term.read', re: 'r' },
      { t: 'term.read', re: 'r', id, extra: 1 },
      { t: 'term.line', re: 'r', id },
      { t: 'term.line', re: 'r', id, row: -1 },
      { t: 'term.line', re: 'r', id, row: 300 },
      { t: 'term.line', re: 'r', id, row: 1.5 },
      { t: 'term.line', re: 'r', id, row: '1' },
      { t: 'term.line', re: 'r', id: 'short', row: 1 },
      { t: 'power', re: 'r', action: 'SHUTDOWN' },
      { t: 'power', re: 'r' },
      { t: 'clip.get', re: '' },
      { t: 'clip.get', re: 'a'.repeat(65) },
      { t: 'clip.get', re: 'has space' },
      { t: 'unlock', assertion: {} },
      { t: 'unlock', assertion: { ...assertion, response: { ...assertion.response, extra: 1 } } },
      { t: 'unlock', assertion: { ...assertion, type: 'password' } },
      { t: 'unlock' },
    ]
    for (const m of bad) {
      expect(() => decodeMessage(json(m), 'phone')).toThrow(ProtocolError)
    }
  })

  it('rejects bad agent messages', () => {
    const bad: unknown[] = [
      { t: 'state', unlocked: true, host: 'h', terms: [] },
      { t: 'state', unlocked: false, host: 'h', terms: [], token: 'a.b' },
      { t: 'state', unlocked: true, host: 'h', terms: [], token: 'has space' },
      { t: 'state', unlocked: true, host: 'h', terms: [], token: '' },
      { t: 'state', unlocked: false, host: 'h', terms: [{ id, shell: 'bash' }] },
      { t: 'state', unlocked: false, host: 'h', terms: [{ id: 'x', shell: 'zsh' }] },
      { t: 'state', unlocked: false, host: 'h', terms: [{ id, shell: 'zsh', x: 1 }] },
      { t: 'state', unlocked: 'yes', host: 'h', terms: [] },
      { t: 'state', unlocked: false, terms: [] },
      { t: 'clip.list', state: 'off', items: [] },
      { t: 'clip.list', re: 'r', state: 'on', items: [] },
      { t: 'clip.list', re: 'r', state: 'available' },
      { t: 'clip.list', re: 'r', state: 'off', items: [textItem] },
      { t: 'clip.list', re: 'r', state: 'unsupported', items: [textItem] },
      { t: 'clip.list', re: 'r', state: 'available', items: [{ ...textItem, kind: 'file' }] },
      { t: 'clip.list', re: 'r', state: 'available', items: [{ ...textItem, id: 'x' }] },
      { t: 'clip.list', re: 'r', state: 'available', items: [{ ...textItem, at: -1 }] },
      { t: 'clip.list', re: 'r', state: 'available', items: [{ ...textItem, at: 1.5 }] },
      { t: 'clip.list', re: 'r', state: 'available', items: [{ ...textItem, extra: 1 }] },
      { t: 'clip.list', re: 'r', state: 'available', items: [{ ...imageItem, preview: 'x' }] },
      { t: 'clip.list', re: 'r', state: 'available', items: [{ ...imageItem, cut: true }] },
      { t: 'clip.text', text: 'x' },
      { t: 'clip.text', re: 'r' },
      { t: 'ok' },
      { t: 'error', code: 'x' },
      { t: 'error', message: 'x' },
      { t: 'clip.value', text: 'x' },
      { t: 'term.opened', re: 'r' },
      { t: 'term.output', id },
      { t: 'term.exit' },
      { t: 'term.text', text: 'x' },
      { t: 'term.text', re: 'r' },
      { t: 'term.text', re: 'r', text: 'x', extra: 1 },
    ]
    for (const m of bad) {
      expect(() => decodeMessage(json(m), 'agent')).toThrow(ProtocolError)
    }
  })

  it('rejects bad file messages', () => {
    const bad: unknown[] = [
      { t: 'file.offer', id, name: 'a', size: 1.5, sha256: sha },
      { t: 'file.offer', id, name: 'a', size: 1, sha256: toBase64Url(new Uint8Array(31)) },
      { t: 'file.offer', id, name: 'a', size: 1 },
      { t: 'file.offer', id, name: 5, size: 1, sha256: sha },
      { t: 'file.ack', id, offset: 1.5 },
      { t: 'file.ack', id, offset: '0' },
      { t: 'file.ack', id },
      { t: 'file.done' },
      { t: 'file.cancel', id },
      { t: 'file.cancel', id, reason: 7 },
    ]
    for (const m of bad) {
      expect(() => decodeMessage(json(m), 'phone')).toThrow(ProtocolError)
      expect(() => decodeMessage(json(m), 'agent')).toThrow(ProtocolError)
    }
  })

  it('rejects empty input, unknown kinds, bad JSON and bad UTF-8', () => {
    for (const bytes of [
      new Uint8Array(0),
      new Uint8Array([2]),
      new Uint8Array([255, 1, 2]),
      new Uint8Array([0]),
      concat(new Uint8Array([0]), utf8('{"t":')),
      new Uint8Array([0, 0xff, 0xfe]),
    ]) {
      expect(() => decodeMessage(bytes, 'phone')).toThrow(ProtocolError)
      expect(() => decodeMessage(bytes, 'agent')).toThrow(ProtocolError)
    }
  })

  it('does not put the clipboard text in the error', () => {
    const bytes = json({ t: 'clip.set', re: 'r', text: 'hunter2 password', secret: 'maybe' })
    try {
      decodeMessage(bytes, 'phone')
      expect.unreachable()
    } catch (error) {
      expect((error as Error).message).not.toContain('hunter2')
      expect((error as Error).message).not.toContain('password')
    }
  })
})

describe('size limits', () => {
  const edge = (n: number, f: (text: string) => Record<string, unknown>) => ({
    ok: decodeMessage(json(f('a'.repeat(n))), 'phone'),
    over: () => decodeMessage(json(f('a'.repeat(n + 1))), 'phone'),
  })

  it('allows clip.set text of exactly 64 KiB and rejects one byte more', () => {
    const e = edge(MAX_TEXT, (text) => ({ t: 'clip.set', re: 'r', text, secret: false }))
    expect(e.ok).toMatchObject({ t: 'clip.set' })
    expect(e.over).toThrow(ProtocolError)
  })

  it('counts UTF-8 bytes, not characters', () => {
    const two = 'é'.repeat(MAX_TEXT / 2)
    const ok = { t: 'clip.set', re: 'r', text: two, secret: false } as const
    expect(decodeMessage(encodeMessage(ok), 'phone')).toEqual(ok)
    expect(() => decodeMessage(json({ ...ok, text: `${two}a` }), 'phone')).toThrow(ProtocolError)
    expect(() => decodeMessage(json({ ...ok, text: `${two.slice(1)}€` }), 'phone')).toThrow(
      ProtocolError,
    )
  })

  it('allows term.input data of exactly 64 KiB and rejects one byte more', () => {
    const e = edge(MAX_TEXT, (data) => ({ t: 'term.input', id, data }))
    expect(e.ok).toMatchObject({ t: 'term.input' })
    expect(e.over).toThrow(ProtocolError)
  })

  it('allows clip.value text of exactly 64 KiB and rejects one byte more', () => {
    const make = (n: number) => json({ t: 'clip.value', text: 'a'.repeat(n), secret: false })
    expect(decodeMessage(make(MAX_TEXT), 'agent')).toMatchObject({ t: 'clip.value' })
    expect(() => decodeMessage(make(MAX_TEXT + 1), 'agent')).toThrow(ProtocolError)
  })

  it('limits a preview to 200 characters and a list to 25 items', () => {
    const list = (items: unknown[]) => json({ t: 'clip.list', re: 'r', state: 'available', items })
    const withPreview = (n: number) => ({ ...textItem, preview: 'a'.repeat(n), cut: true })
    expect(decodeMessage(list([withPreview(MAX_PREVIEW)]), 'agent')).toMatchObject({
      t: 'clip.list',
    })
    expect(() => decodeMessage(list([withPreview(MAX_PREVIEW + 1)]), 'agent')).toThrow(
      ProtocolError,
    )
    expect(decodeMessage(list(Array(MAX_HISTORY).fill(textItem)), 'agent')).toMatchObject({
      t: 'clip.list',
    })
    expect(() => decodeMessage(list(Array(MAX_HISTORY + 1).fill(textItem)), 'agent')).toThrow(
      ProtocolError,
    )
  })

  it('allows clip.text of exactly 64 KiB and rejects one byte more', () => {
    const make = (n: number) => json({ t: 'clip.text', re: 'r', text: 'a'.repeat(n) })
    expect(decodeMessage(make(MAX_TEXT), 'agent')).toMatchObject({ t: 'clip.text' })
    expect(() => decodeMessage(make(MAX_TEXT + 1), 'agent')).toThrow(ProtocolError)
  })

  it('allows term.text of exactly 64 KiB and rejects one byte more', () => {
    const make = (n: number) => json({ t: 'term.text', re: 'r', text: 'a'.repeat(n) })
    expect(decodeMessage(make(MAX_TEXT), 'agent')).toMatchObject({ t: 'term.text' })
    expect(() => decodeMessage(make(MAX_TEXT + 1), 'agent')).toThrow(ProtocolError)
  })

  it('limits cols to 2..500 and rows to 1..300', () => {
    const open = (cols: number, rows: number) =>
      json({ t: 'term.open', re: 'r', shell: 'zsh', cols, rows })
    expect(decodeMessage(open(2, 1), 'phone')).toMatchObject({ cols: 2, rows: 1 })
    expect(decodeMessage(open(500, 300), 'phone')).toMatchObject({ cols: 500, rows: 300 })
    for (const [c, r] of [
      [1, 1],
      [501, 1],
      [2, 0],
      [2, 301],
      [-2, 1],
    ] as const) {
      expect(() => decodeMessage(open(c, r), 'phone')).toThrow(ProtocolError)
    }
    const attach = (cols: number, rows: number) =>
      json({ t: 'term.attach', re: 'r', id, cols, rows })
    const resize = (cols: number, rows: number) => json({ t: 'term.resize', id, cols, rows })
    for (const make of [attach, resize]) {
      expect(decodeMessage(make(500, 300), 'phone')).toMatchObject({ cols: 500, rows: 300 })
      expect(decodeMessage(make(2, 1), 'phone')).toMatchObject({ cols: 2, rows: 1 })
      expect(() => decodeMessage(make(501, 1), 'phone')).toThrow(ProtocolError)
      expect(() => decodeMessage(make(1, 1), 'phone')).toThrow(ProtocolError)
      expect(() => decodeMessage(make(2, 301), 'phone')).toThrow(ProtocolError)
      expect(() => decodeMessage(make(2, 0), 'phone')).toThrow(ProtocolError)
    }
  })

  it('limits the length a saved command reports to 1..MAX_TYPED, and allows nothing else in it', () => {
    const typed = (length: unknown, extra = {}) => json({ t: 'term.typed', id, length, ...extra })
    expect(decodeMessage(typed(1), 'phone')).toMatchObject({ length: 1 })
    expect(decodeMessage(typed(MAX_TYPED), 'phone')).toMatchObject({ length: MAX_TYPED })
    for (const bad of [
      typed(0),
      typed(MAX_TYPED + 1),
      typed(1.5),
      typed('1'),
      typed(1, { text: 'x' }),
    ]) {
      expect(() => decodeMessage(bad, 'phone')).toThrow(ProtocolError)
    }
  })

  it('limits file names to 1..255 characters', () => {
    const offer = (name: string) => json({ t: 'file.offer', id, name, size: 1, sha256: sha })
    expect(decodeMessage(offer('a'), 'agent')).toMatchObject({ name: 'a' })
    expect(decodeMessage(offer('a'.repeat(255)), 'agent')).toMatchObject({ t: 'file.offer' })
    expect(() => decodeMessage(offer(''), 'agent')).toThrow(ProtocolError)
    expect(() => decodeMessage(offer('a'.repeat(256)), 'agent')).toThrow(ProtocolError)
  })

  it('limits file size to 0..100 MiB and offsets to the same range', () => {
    const offer = (size: number) => json({ t: 'file.offer', id, name: 'a', size, sha256: sha })
    const ack = (offset: number) => json({ t: 'file.ack', id, offset })
    expect(decodeMessage(offer(0), 'agent')).toMatchObject({ size: 0 })
    expect(decodeMessage(offer(MAX_FILE_SIZE), 'agent')).toMatchObject({ size: MAX_FILE_SIZE })
    expect(() => decodeMessage(offer(MAX_FILE_SIZE + 1), 'agent')).toThrow(ProtocolError)
    expect(() => decodeMessage(offer(-1), 'agent')).toThrow(ProtocolError)
    expect(decodeMessage(ack(MAX_FILE_SIZE), 'agent')).toMatchObject({ offset: MAX_FILE_SIZE })
    expect(() => decodeMessage(ack(MAX_FILE_SIZE + 1), 'agent')).toThrow(ProtocolError)
    expect(() => decodeMessage(ack(-1), 'agent')).toThrow(ProtocolError)
  })

  it('limits chunks to 256 KiB of data and to the file size', () => {
    const make = (offset: bigint, length: number): Uint8Array => {
      const head = new Uint8Array(25)
      head[0] = 1
      head.set(new Uint8Array(16).fill(9), 1)
      new DataView(head.buffer).setBigUint64(17, offset)
      return concat(head, new Uint8Array(length).fill(5))
    }
    expect(decodeMessage(make(0n, CHUNK_SIZE), 'agent')).toMatchObject({ t: 'file.chunk' })
    expect(() => decodeMessage(make(0n, CHUNK_SIZE + 1), 'agent')).toThrow(ProtocolError)
    expect(() => decodeMessage(make(0n, 0), 'agent')).toThrow(ProtocolError)
    expect(() => decodeMessage(new Uint8Array(24).fill(1), 'agent')).toThrow(ProtocolError)
    const last = BigInt(MAX_FILE_SIZE - 1)
    expect(decodeMessage(make(last, 1), 'agent')).toMatchObject({ offset: MAX_FILE_SIZE - 1 })
    expect(() => decodeMessage(make(last, 2), 'agent')).toThrow(ProtocolError)
    expect(() => decodeMessage(make(2n ** 64n - 1n, 1), 'agent')).toThrow(ProtocolError)
    expect(() => decodeMessage(make(BigInt(MAX_FILE_SIZE), 1), 'agent')).toThrow(ProtocolError)
  })
})

describe('encodeMessage', () => {
  it('refuses messages that do not pass the schemas', () => {
    const bad = [
      { t: 'lock', extra: 1 },
      { t: 'clip.set', re: 'r', text: 'x'.repeat(MAX_TEXT + 1), secret: false },
      { t: 'nope' },
      { t: 'file.chunk', id, offset: 0, data: new Uint8Array(0) },
      { t: 'file.chunk', id, offset: 0, data: new Uint8Array(CHUNK_SIZE + 1) },
      { t: 'file.chunk', id: 'bad', offset: 0, data: new Uint8Array(1) },
      { t: 'file.chunk', id, offset: -1, data: new Uint8Array(1) },
    ] as unknown as PhoneMessageType[]
    for (const m of bad) {
      expect(() => encodeMessage(m)).toThrow(ProtocolError)
    }
  })

  it('accepts a full 256 KiB chunk', () => {
    const full: FileChunk = { t: 'file.chunk', id, offset: 0, data: new Uint8Array(CHUNK_SIZE) }
    expect(encodeMessage(full)).toHaveLength(1 + 16 + 8 + CHUNK_SIZE)
  })

  it('always fits a full history list in one frame, even with every preview escaped', () => {
    const full = {
      t: 'clip.list',
      re: 'a'.repeat(64),
      state: 'available',
      items: Array.from({ length: MAX_HISTORY }, () => ({
        ...textItem,
        at: Number.MAX_SAFE_INTEGER,
        preview: '\u0001'.repeat(MAX_PREVIEW),
        cut: true,
      })),
    } as const
    expect(encodeMessage(full).length).toBeLessThan(MAX_PLAINTEXT / 4)
  })

  it('refuses a message whose encoding cannot fit in one frame', () => {
    const text = '\u0001'.repeat(MAX_TEXT)
    expect(() => encodeMessage({ t: 'clip.set', re: 'r', text, secret: false })).toThrow(
      ProtocolError,
    )
    const fits = '\u0001'.repeat(Math.floor((MAX_PLAINTEXT - 60) / 6))
    expect(
      encodeMessage({ t: 'clip.set', re: 'r', text: fits, secret: false }).length,
    ).toBeLessThanOrEqual(MAX_PLAINTEXT)
  })
})

describe('devices and activity messages', () => {
  const entry = { at: 1, id: 'dev-1', name: 'My Pixel', action: 'clip.read', detail: '' }
  const device = { id: 'dev-1', name: 'n', online: true, unlocked: true, seen: null, owner: false }

  it('lets an action name that this version does not know through', () => {
    const list = {
      t: 'activity.list',
      re: 'r',
      entries: [{ ...entry, action: 'screen.viewed2' }],
    }
    expect(decodeMessage(json(list), 'agent')).toEqual(list)
  })

  it.each([
    ['upper case action', { t: 'activity.list', re: 'r', entries: [{ ...entry, action: 'Clip' }] }],
    [
      'long detail',
      { t: 'activity.list', re: 'r', entries: [{ ...entry, detail: 'a'.repeat(101) }] },
    ],
    ['extra entry field', { t: 'activity.list', re: 'r', entries: [{ ...entry, text: 'x' }] }],
    ['too many entries', { t: 'activity.list', re: 'r', entries: Array(201).fill(entry) }],
    [
      'long name',
      { t: 'dev.list', re: 'r', self: 'a', devices: [{ ...device, name: 'a'.repeat(65) }] },
    ],
    ['extra device field', { t: 'dev.list', re: 'r', self: 'a', devices: [{ ...device, x: 1 }] }],
    ['no self', { t: 'dev.list', re: 'r', devices: [] }],
    ['too many devices', { t: 'dev.list', re: 'r', self: 'a', devices: Array(65).fill(device) }],
    ['fractional seen', { t: 'dev.list', re: 'r', self: 'a', devices: [{ ...device, seen: 1.5 }] }],
    ['bad terminal id', { t: 'term.owners', re: 'r', owners: [{ id: 'x', by: null }] }],
  ])('rejects %s', (_name, message) => {
    expect(() => decodeMessage(json(message), 'agent')).toThrow(ProtocolError)
  })

  it.each([
    ['a bad device id', { t: 'dev.remove', re: 'r', id: 'a b' }],
    ['no id', { t: 'dev.disconnect', re: 'r' }],
    ['a bad filter', { t: 'activity.get', re: 'r', device: '' }],
    ['an extra field', { t: 'term.who', re: 'r', x: 1 }],
  ])('rejects a phone request with %s', (_name, message) => {
    expect(() => decodeMessage(json(message), 'phone')).toThrow(ProtocolError)
  })

  it('fits the largest answers in one message', () => {
    const name = '😀'.repeat(32)
    const full = {
      t: 'activity.list',
      re: 'r',
      entries: Array(200).fill({ ...entry, id: 'a'.repeat(64), name, detail: '😀'.repeat(25) }),
    } as const
    expect(encodeMessage(full).length).toBeLessThan(MAX_PLAINTEXT)
    const devices = {
      t: 'dev.list',
      re: 'r',
      self: 'a',
      devices: Array(64).fill({ ...device, name }),
    } as const
    expect(encodeMessage(devices).length).toBeLessThan(MAX_PLAINTEXT)
  })
})
