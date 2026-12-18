import { MAX_PLAINTEXT, MAX_TEXT } from '@copy-pasta/protocol'

export function fitsMessage(text: string): boolean {
  return (
    Buffer.byteLength(text) <= MAX_TEXT &&
    Buffer.byteLength(JSON.stringify(text)) <= MAX_PLAINTEXT - 256
  )
}
