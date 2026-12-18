import { type AgentMessage, fromBase64Url } from '@copy-pasta/protocol'
import type { Connection } from '../net/connection.ts'

export type Picture = {
  url: string
  width: number
  height: number
  at: number
  // Set for a frame of the live view, which the phone acknowledges once it shows it.
  frame?: number
}

type Image = Extract<AgentMessage, { t: 'screen.image' }>

class IncompleteError extends Error {
  constructor() {
    super('The picture arrived damaged. Refresh to try again.')
  }
}

// The parts of a picture as one blob, or a refusal when one is missing or the size is not what the laptop said.
export function joinParts(
  parts: ReadonlyMap<number, Uint8Array>,
  count: number,
  bytes: number,
): Blob {
  const ordered = Array.from({ length: count }, (_, index) => parts.get(index))
  const whole = ordered.filter((part): part is Uint8Array => part !== undefined)
  const size = whole.reduce((sum, part) => sum + part.length, 0)
  if (whole.length !== count || size !== bytes) throw new IncompleteError()
  return new Blob(whole as BlobPart[], { type: 'image/jpeg' })
}

// Asks for the screen and puts the parts together. The parts come before the answer, with no `re`,
// so they are collected by `shot` while the request waits, and checked when the answer comes.
export async function readScreen(
  conn: Connection,
  now: () => number,
  make: (blob: Blob) => string = (blob) => URL.createObjectURL(blob),
  // One monitor, as `mon.list` numbers them; without it the picture shows the whole desktop.
  monitor?: number,
): Promise<Picture> {
  const parts = new Map<number, Uint8Array>()
  let asked = ''
  const stop = conn.onMessage((message) => {
    if (message.t === 'screen.part' && message.shot === asked) {
      parts.set(message.index, fromBase64Url(message.data))
    }
  })
  let image: Image
  try {
    const reply = await conn.request((re) => {
      asked = re
      return monitor === undefined ? { t: 'screen.get', re } : { t: 'mon.shot', re, monitor }
    })
    if (reply.t !== 'screen.image') throw new IncompleteError()
    image = reply
  } finally {
    stop()
  }
  const blob = joinParts(parts, image.parts, image.bytes)
  return { url: make(blob), width: image.width, height: image.height, at: now() }
}

const SLOP = 12
const STEP = 40

export type Gesture = { x: number; y: number; toX: number; toY: number }

// A finger that moved less than this counts as a tap.
export const isTap = (g: Gesture): boolean => Math.hypot(g.toX - g.x, g.toY - g.y) < SLOP

// Swipe distance to wheel notches: a finger moving up scrolls the page down, which is a negative wheel.
export function scrollSteps(dy: number): number {
  const steps = Math.round(dy / STEP)
  return Math.max(-20, Math.min(20, steps))
}

// Where a point of the screen (client pixels) falls in the picture, or undefined outside it.
export function toPicture(
  point: { x: number; y: number },
  box: { left: number; top: number; width: number; height: number },
  picture: { width: number; height: number },
): { x: number; y: number } | undefined {
  if (box.width <= 0 || box.height <= 0) return undefined
  const x = Math.floor(((point.x - box.left) / box.width) * picture.width)
  const y = Math.floor(((point.y - box.top) / box.height) * picture.height)
  if (x < 0 || y < 0 || x >= picture.width || y >= picture.height) return undefined
  return { x, y }
}
