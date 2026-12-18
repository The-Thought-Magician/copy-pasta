// Bytes that pass for a JPEG of the given size: the start marker and a frame header, then padding.
export function fakeJpeg(width: number, height: number, length = 64): Buffer {
  const head = [
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
  ]
  const jpeg = Buffer.alloc(Math.max(length, head.length + 8))
  jpeg.set(head)
  return jpeg
}

// What `run` returns for binary output.
export const asOutput = (bytes: Buffer): string => bytes.toString('latin1')
