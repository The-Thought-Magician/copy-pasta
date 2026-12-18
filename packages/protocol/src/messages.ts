import { z } from 'zod'
import { approveAgentMessages, approvePhoneMessages } from './approve.ts'
import { concat, fromBase64Url, fromUtf8, toBase64Url, utf8 } from './bytes.ts'
import { isPath, KEY_NAMES, MODIFIERS, PLACES } from './desktop.ts'
import { deviceAgentMessages, devicePhoneMessages } from './devices.ts'
import { directAgentMessages, directEitherMessages, directPhoneMessages } from './direct.ts'
import { ProtocolError } from './errors.ts'
import {
  CHUNK_SIZE,
  MAX_FILE_SIZE,
  MAX_HISTORY,
  MAX_PATH,
  MAX_PLAINTEXT,
  MAX_PREVIEW,
  MAX_SCREEN_HEIGHT,
  MAX_SCREEN_PARTS,
  MAX_SCREEN_WIDTH,
  MAX_SCROLL,
  MAX_TEXT,
  MAX_TYPED,
  SCREEN_PART,
} from './limits.ts'
import { parseLink } from './link.ts'
import { pushAgentMessages, pushPhoneMessages } from './push.ts'
import { b64uSchema, historyIdSchema, idSchema, parseOrThrow, tokenSchema } from './schemas.ts'
import { screenLiveAgentMessages, screenLivePhoneMessages, screenPart } from './screenlive.ts'
import { assertionSchema } from './webauthn.ts'

const re = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const shell = z.enum(['zsh', 'powershell'])
const powerAction = z.enum(['shutdown', 'restart', 'sleep', 'hibernate', 'lock'])
const systemInfo = {
  os: z.enum(['wsl', 'linux', 'darwin']),
  power: z.array(powerAction).max(5),
  shells: z.array(shell).max(2),
}
const systemShape = z.strictObject(systemInfo)
const feature = z.string().regex(/^[a-z][a-z0-9.-]{0,31}$/)
// The serialized form, so that every receiver opens the same text.
const link = z.string().transform((text, ctx) => {
  const href = parseLink(text)
  if (href === undefined) ctx.issues.push({ code: 'custom', input: text, message: 'not a link' })
  return href ?? ''
})
const cols = z.number().int().min(2).max(500)
const rows = z.number().int().min(1).max(300)
const screenRow = z.number().int().min(0).max(299)
const limitedText = z.string().refine((text) => utf8(text).length <= MAX_TEXT)
const historyItem = z
  .strictObject({
    id: historyIdSchema,
    kind: z.enum(['text', 'image', 'other']),
    at: z.number().int().min(0),
    preview: z.string().max(MAX_PREVIEW),
    cut: z.boolean(),
  })
  .refine((item) => item.kind === 'text' || (item.preview === '' && !item.cut))
// Coordinates are in pixels of the picture the laptop sent, which is at most this large.
const px = z
  .number()
  .int()
  .min(0)
  .max(MAX_SCREEN_WIDTH - 1)
const py = z
  .number()
  .int()
  .min(0)
  .max(MAX_SCREEN_HEIGHT - 1)
const typedText = z
  .string()
  .min(1)
  .refine((text) => utf8(text).length <= MAX_TYPED)
const keyName = z.enum(KEY_NAMES)
const modifiers = z
  .array(z.enum(MODIFIERS))
  .max(MODIFIERS.length)
  .refine((list) => new Set(list).size === list.length)
const pathText = z.string().max(MAX_PATH).refine(isPath)
const fileSize = z.number().int().min(0).max(MAX_FILE_SIZE)

const phoneOnly = [
  z.strictObject({ t: z.literal('unlock'), assertion: assertionSchema }),
  z.strictObject({ t: z.literal('lock') }),
  z.strictObject({ t: z.literal('clip.set'), re, text: limitedText, secret: z.boolean() }),
  z.strictObject({ t: z.literal('clip.get'), re }),
  z.strictObject({ t: z.literal('clip.history'), re }),
  z.strictObject({ t: z.literal('clip.item'), re, id: historyIdSchema }),
  z.strictObject({ t: z.literal('term.open'), re, shell, cols, rows }),
  z.strictObject({ t: z.literal('term.attach'), re, id: idSchema, cols, rows }),
  z.strictObject({ t: z.literal('term.input'), id: idSchema, data: limitedText }),
  z.strictObject({ t: z.literal('term.resize'), id: idSchema, cols, rows }),
  z.strictObject({ t: z.literal('term.detach'), id: idSchema }),
  // Tells the laptop how many characters a saved command typed into a terminal; the text itself is only in `term.input`.
  z.strictObject({
    t: z.literal('term.typed'),
    id: idSchema,
    length: z.number().int().min(1).max(MAX_TYPED),
  }),
  z.strictObject({ t: z.literal('term.kill'), id: idSchema }),
  z.strictObject({ t: z.literal('term.read'), re, id: idSchema }),
  z.strictObject({ t: z.literal('term.line'), re, id: idSchema, row: screenRow }),
  z.strictObject({ t: z.literal('power'), re, action: powerAction }),
  z.strictObject({ t: z.literal('sys.get'), re }),
  z.strictObject({ t: z.literal('features.get'), re }),
  z.strictObject({ t: z.literal('status.get'), re }),
  z.strictObject({ t: z.literal('link.open'), re, url: link }),
  ...devicePhoneMessages,
  ...directPhoneMessages,
  z.strictObject({ t: z.literal('screen.get'), re }),
  z.strictObject({
    t: z.literal('input.mouse'),
    re,
    action: z.enum(['click', 'right', 'double', 'move']),
    x: px,
    y: py,
  }),
  // A click with keys held, such as Shift+click. Only a laptop that lists "input.mods" is sent it.
  z.strictObject({
    t: z.literal('input.click'),
    re,
    action: z.enum(['click', 'right', 'double']),
    x: px,
    y: py,
    mods: modifiers,
  }),
  z.strictObject({ t: z.literal('input.drag'), re, x: px, y: py, toX: px, toY: py }),
  z.strictObject({
    t: z.literal('input.scroll'),
    re,
    x: px,
    y: py,
    steps: z
      .number()
      .int()
      .min(-MAX_SCROLL)
      .max(MAX_SCROLL)
      .refine((steps) => steps !== 0),
  }),
  z.strictObject({ t: z.literal('input.text'), re, text: typedText }),
  z.strictObject({ t: z.literal('input.keys'), re, key: keyName, mods: modifiers }),
  z.strictObject({ t: z.literal('open.path'), re, path: pathText }),
  z.strictObject({ t: z.literal('open.place'), re, place: z.enum(PLACES) }),
  z.strictObject({ t: z.literal('desk.unlock'), re }),
  ...screenLivePhoneMessages,
  ...pushPhoneMessages,
  ...approvePhoneMessages,
] as const

const agentOnly = [
  z
    .strictObject({
      t: z.literal('state'),
      unlocked: z.boolean(),
      host: z.string(),
      terms: z.array(z.strictObject({ id: idSchema, shell })),
      token: tokenSchema.optional(),
    })
    .refine((state) => state.unlocked === (state.token !== undefined)),
  z.strictObject({ t: z.literal('ok'), re }),
  z.strictObject({
    t: z.literal('error'),
    code: z.string(),
    message: z.string(),
    re: re.optional(),
  }),
  z.strictObject({
    t: z.literal('clip.value'),
    text: limitedText,
    secret: z.boolean(),
    re: re.optional(),
  }),
  z
    .strictObject({
      t: z.literal('clip.list'),
      re,
      state: z.enum(['available', 'off', 'unsupported']),
      items: z.array(historyItem).max(MAX_HISTORY),
    })
    .refine((list) => list.state === 'available' || list.items.length === 0),
  z.strictObject({ t: z.literal('clip.text'), re, text: limitedText }),
  z.strictObject({ t: z.literal('term.opened'), re, id: idSchema }),
  z.strictObject({ t: z.literal('term.output'), id: idSchema, data: z.string() }),
  z.strictObject({ t: z.literal('term.exit'), id: idSchema }),
  z.strictObject({ t: z.literal('term.text'), re, text: limitedText }),
  z.strictObject({ t: z.literal('sys.info'), re, ...systemInfo }),
  z.strictObject({ t: z.literal('features.info'), re, features: z.array(feature).max(64) }),
  z.strictObject({
    t: z.literal('status.info'),
    re,
    uptime: z.number().int().min(0),
    battery: z
      .strictObject({ percent: z.number().int().min(0).max(100), charging: z.boolean() })
      .nullable(),
  }),
  ...deviceAgentMessages,
  ...directAgentMessages,
  ...pushAgentMessages,
  ...approveAgentMessages,
  // The picture comes first, in parts, then `screen.image` says it is complete. The parts carry no `re`,
  // so the request is answered only when every part has arrived. `shot` is the `re` of the request.
  z.strictObject({
    t: z.literal('screen.part'),
    shot: re,
    index: z
      .number()
      .int()
      .min(0)
      .max(MAX_SCREEN_PARTS - 1),
    data: screenPart,
  }),
  z.strictObject({
    t: z.literal('screen.image'),
    re,
    parts: z.number().int().min(1).max(MAX_SCREEN_PARTS),
    bytes: z
      .number()
      .int()
      .min(1)
      .max(SCREEN_PART * MAX_SCREEN_PARTS),
    width: z.number().int().min(1).max(MAX_SCREEN_WIDTH),
    height: z.number().int().min(1).max(MAX_SCREEN_HEIGHT),
    left: z.number().int(),
    top: z.number().int(),
    desktopWidth: z.number().int().min(1),
    desktopHeight: z.number().int().min(1),
  }),
  ...screenLiveAgentMessages,
] as const

const eitherWay = [
  z.strictObject({
    t: z.literal('file.offer'),
    id: idSchema,
    name: z.string().min(1).max(255),
    size: fileSize,
    sha256: b64uSchema(32),
  }),
  z.strictObject({ t: z.literal('file.ack'), id: idSchema, offset: fileSize }),
  z.strictObject({ t: z.literal('file.done'), id: idSchema }),
  z.strictObject({ t: z.literal('file.cancel'), id: idSchema, reason: z.string() }),
  ...directEitherMessages,
] as const

export const PhoneMessage = z.discriminatedUnion('t', [...phoneOnly, ...eitherWay])
export const AgentMessage = z.discriminatedUnion('t', [...agentOnly, ...eitherWay])
export type PhoneMessage = z.infer<typeof PhoneMessage>
export type AgentMessage = z.infer<typeof AgentMessage>
export type SystemInfo = z.infer<typeof systemShape>

// An `ok` for a request no phone made. A phone that predates `sys.get` drops it, because no request waits for it.
// A phone that knows it answers with `sys.get`. Only an agent on Linux or macOS sends it.
export const SYSTEM_HINT = { t: 'ok', re: 'cp-system' } as const satisfies AgentMessage

// The same for features: an `ok` for a request nobody made, sent by every agent that has features after an unlocked `state`.
// A phone that knows it answers with `features.get`; an older phone drops it. See docs/protocol.md, "Features".
export const FEATURES_HINT = { t: 'ok', re: 'cp-features' } as const satisfies AgentMessage

const chunkSchema = z.strictObject({
  t: z.literal('file.chunk'),
  id: idSchema,
  offset: fileSize,
  data: z.instanceof(Uint8Array).refine((data) => data.length >= 1 && data.length <= CHUNK_SIZE),
})
export type FileChunk = z.infer<typeof chunkSchema>

const CHUNK_HEAD = 1 + 16 + 8

function sized(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  if (bytes.length > MAX_PLAINTEXT) throw new ProtocolError('message too large')
  return bytes
}

export function encodeMessage(
  message: PhoneMessage | AgentMessage | FileChunk,
): Uint8Array<ArrayBuffer> {
  if (message.t === 'file.chunk') {
    const chunk = parseOrThrow(chunkSchema, message)
    const head = new Uint8Array(CHUNK_HEAD)
    head[0] = 1
    head.set(fromBase64Url(chunk.id), 1)
    new DataView(head.buffer).setBigUint64(17, BigInt(chunk.offset))
    return sized(concat(head, chunk.data))
  }
  const parsed = parseOrThrow(z.union([PhoneMessage, AgentMessage]), message)
  return sized(concat(new Uint8Array([0]), utf8(JSON.stringify(parsed))))
}

function decodeChunk(bytes: Uint8Array): FileChunk {
  if (bytes.length < CHUNK_HEAD) throw new ProtocolError('invalid message')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return parseOrThrow(chunkSchema, {
    t: 'file.chunk',
    id: toBase64Url(bytes.subarray(1, 17)),
    offset: Number(view.getBigUint64(17)),
    data: new Uint8Array(bytes.subarray(CHUNK_HEAD)),
  })
}

function decodeJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(fromUtf8(bytes.subarray(1)))
  } catch {
    throw new ProtocolError('invalid message')
  }
}

export function decodeMessage(bytes: Uint8Array, from: 'phone'): PhoneMessage | FileChunk
export function decodeMessage(bytes: Uint8Array, from: 'agent'): AgentMessage | FileChunk
export function decodeMessage(
  bytes: Uint8Array,
  from: 'phone' | 'agent',
): PhoneMessage | AgentMessage | FileChunk {
  const kind = bytes[0]
  if (kind === 1) {
    const chunk = decodeChunk(bytes)
    if (chunk.offset + chunk.data.length > MAX_FILE_SIZE) throw new ProtocolError('invalid message')
    return chunk
  }
  if (kind === 0)
    return parseOrThrow(from === 'phone' ? PhoneMessage : AgentMessage, decodeJson(bytes))
  throw new ProtocolError('invalid message')
}
