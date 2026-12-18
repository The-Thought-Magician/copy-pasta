import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto'
import { fromBase64Url, toBase64Url } from '@copy-pasta/protocol'
import { expect } from 'vitest'

export function phone() {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    ecdh,
    sub: {
      endpoint: 'https://push.example.com/send/abc',
      p256dh: toBase64Url(new Uint8Array(ecdh.getPublicKey())),
      auth: toBase64Url(new Uint8Array(16).fill(9)),
    },
  }
}

const kdf = (key: Uint8Array, salt: Uint8Array, info: string, length: number) =>
  Buffer.from(hkdfSync('sha256', key, salt, Buffer.from(info), length))

// The receiving side of RFC 8291, written from the RFC and not from the code under test.
export function decrypt(body: Uint8Array, ua: ReturnType<typeof phone>): string {
  const salt = body.subarray(0, 16)
  const sender = body.subarray(21, 21 + (body[20] as number))
  const data = body.subarray(21 + sender.length)
  const secret = ua.ecdh.computeSecret(sender)
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ua.ecdh.getPublicKey(), sender])
  const ikm = Buffer.from(hkdfSync('sha256', secret, fromBase64Url(ua.sub.auth), info, 32))
  const decipher = createDecipheriv(
    'aes-128-gcm',
    kdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16),
    kdf(ikm, salt, 'Content-Encoding: nonce\0', 12),
  )
  decipher.setAuthTag(data.subarray(data.length - 16))
  const plain = Buffer.concat([
    decipher.update(data.subarray(0, data.length - 16)),
    decipher.final(),
  ])
  expect(plain.at(-1)).toBe(2)
  return plain.subarray(0, -1).toString()
}
