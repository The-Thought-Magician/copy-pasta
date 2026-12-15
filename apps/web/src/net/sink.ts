import { sha256 } from '@copy-pasta/protocol'

// Holds a download in memory. It trusts the offset it is given, so a chunk that arrives twice replaces the first copy.
export function createSink() {
  let pieces: Uint8Array<ArrayBuffer>[] = []
  let length = 0

  function cutAt(offset: number): void {
    const kept: Uint8Array<ArrayBuffer>[] = []
    let at = 0
    for (const piece of pieces) {
      if (at >= offset) break
      kept.push(at + piece.length <= offset ? piece : piece.slice(0, offset - at))
      at += piece.length
    }
    pieces = kept
    length = offset
  }

  return {
    chunks: () => pieces,
    held: () => length,
    async write(offset: number, data: Uint8Array) {
      if (offset > length) throw new Error('gap in downloaded data')
      if (offset < length) cutAt(offset)
      pieces.push(new Uint8Array(data))
      length += data.length
    },
    hash: () => sha256(...pieces),
  }
}
