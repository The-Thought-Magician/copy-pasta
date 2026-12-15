import { deflateSync } from 'node:zlib'

const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(bytes) {
  let c = 0xffffffff
  for (const b of bytes) c = TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'ascii')
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

export function encodePng(size, rgba) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 6, 0, 0, 0], 8)
  const rows = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    rows[y * (size * 4 + 1)] = 0
    rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const BLUE = [0x1d, 0x4e, 0xd8]
const WHITE = [0xff, 0xff, 0xff]

// Draws the same shapes as public/icon.svg on a 512 grid, scaled into the middle `content` share of the canvas.
export function drawIcon(size, content) {
  const rgba = Buffer.alloc(size * size * 4)
  const scale = (size * content) / 512
  const offset = (size - 512 * scale) / 2
  const inside = (x, y, r) =>
    x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h && corner(x, y, r)
  const corner = (x, y, r) => {
    const cx = Math.min(Math.max(x, r.x + r.r), r.x + r.w - r.r)
    const cy = Math.min(Math.max(y, r.y + r.r), r.y + r.h - r.r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r.r ** 2
  }
  const page = { x: 136, y: 112, w: 240, h: 288, r: 32 }
  const clipOuter = { x: 192, y: 76, w: 128, h: 72, r: 28 }
  const clipInner = { x: 208, y: 92, w: 96, h: 40, r: 12 }
  const bars = [
    { x: 176, y: 208, w: 160, h: 24, r: 12 },
    { x: 176, y: 264, w: 160, h: 24, r: 12 },
    { x: 176, y: 320, w: 104, h: 24, r: 12 },
  ]
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5 - offset) / scale
      const y = (py + 0.5 - offset) / scale
      let color = BLUE
      if (inside(x, y, page) || (inside(x, y, clipOuter) && !inside(x, y, clipInner))) color = WHITE
      if (bars.some((bar) => inside(x, y, bar))) color = BLUE
      if (inside(x, y, clipInner) && !inside(x, y, page)) color = BLUE
      rgba.set([...color, 255], (py * size + px) * 4)
    }
  }
  return rgba
}
