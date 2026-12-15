import { describe, expect, it } from 'vitest'
import {
  answerHello,
  CHUNK_SIZE,
  decodeMessage,
  encodeMessage,
  type FileMessage,
  FileReceiver,
  FileSender,
  generateIdentity,
  MAX_FRAME,
  randomId,
  sha256,
  startPhone,
} from './index.ts'

describe('phone and agent over one channel', () => {
  it('carries a clipboard message and a multi-chunk file within the frame limit', async () => {
    const agent = await generateIdentity()
    const phone = await generateIdentity()
    const p = await startPhone(phone, agent.publicKey, 'dev_1')
    const a = await answerHello(agent, phone.publicKey, p.hello)
    const phoneSide = await p.finish(a.welcome)
    const agentSide = await a.finish(phoneSide.message)

    const clip = { t: 'clip.set', re: 'r1', text: 'hello', secret: false } as const
    const frame = await phoneSide.channel.seal(encodeMessage(clip))
    expect(decodeMessage(await agentSide.channel.open(frame), 'phone')).toEqual(clip)

    const content = new Uint8Array(2 * CHUNK_SIZE + 9).map((_, i) => i % 251)
    const sender = new FileSender({
      id: randomId(),
      name: 'a.bin',
      size: content.length,
      sha256: await sha256(content),
      read: async (offset, length) => content.slice(offset, offset + length),
    })
    let stored = new Uint8Array(0)
    const receiver = new FileReceiver({
      write: async (offset, data) => {
        const grown = new Uint8Array(Math.max(stored.length, offset + data.length))
        grown.set(stored)
        grown.set(data, offset)
        stored = grown
      },
      hash: () => sha256(stored),
    })
    let toAgent: FileMessage[] = [sender.offer()]
    while (toAgent.length > 0) {
      const toPhone: FileMessage[] = []
      for (const message of toAgent) {
        const sealed = await phoneSide.channel.seal(encodeMessage(message))
        expect(sealed.length).toBeLessThanOrEqual(MAX_FRAME)
        const got = decodeMessage(await agentSide.channel.open(sealed), 'phone')
        toPhone.push(...(await receiver.handle(got as FileMessage)))
      }
      toAgent = []
      for (const message of toPhone) {
        const sealed = await agentSide.channel.seal(encodeMessage(message))
        const got = decodeMessage(await phoneSide.channel.open(sealed), 'agent')
        toAgent.push(...(await sender.handle(got as FileMessage)))
      }
    }
    expect(stored).toEqual(content)
    expect(sender.status).toBe('done')
  })
})
