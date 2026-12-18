import { createDecipheriv, createECDH, type ECDH, hkdfSync, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { freePort } from './util.ts'

export type Received = { path: string; headers: Record<string, string>; body: Buffer }

// A stand-in for a push service: it takes the POST and answers with the status the test chose.
export type FakePushService = {
  origin: string
  status: number
  received: Received[]
  close(): Promise<void>
}

export async function startPushService(): Promise<FakePushService> {
  const port = await freePort()
  const received: Received[] = []
  const service: FakePushService = {
    origin: `http://127.0.0.1:${port}`,
    status: 201,
    received,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      received.push({
        path: request.url ?? '',
        headers: Object.fromEntries(
          Object.entries(request.headers).map(([name, value]) => [name, String(value)]),
        ),
        body: Buffer.concat(chunks),
      })
      response.statusCode = service.status
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  return service
}

// The phone's side of a push subscription: a P-256 key pair and a 16-byte secret.
export type FakeSubscription = { ecdh: ECDH; auth: Buffer; p256dh: string; authKey: string }

export function makeSubscription(): FakeSubscription {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = randomBytes(16)
  return {
    ecdh,
    auth,
    p256dh: ecdh.getPublicKey().toString('base64url'),
    authKey: auth.toString('base64url'),
  }
}

const kdf = (key: Uint8Array, salt: Uint8Array, info: string, length: number) =>
  Buffer.from(hkdfSync('sha256', key, salt, Buffer.from(info), length))

// RFC 8291, the receiving side: what the browser does before it hands the push to the service worker.
export function decryptPush(body: Buffer, phone: FakeSubscription): unknown {
  const salt = body.subarray(0, 16)
  const sender = body.subarray(21, 21 + (body[20] as number))
  const data = body.subarray(21 + sender.length)
  const secret = phone.ecdh.computeSecret(sender)
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), phone.ecdh.getPublicKey(), sender])
  const ikm = Buffer.from(hkdfSync('sha256', secret, phone.auth, info, 32))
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
  return JSON.parse(plain.subarray(0, -1).toString())
}
