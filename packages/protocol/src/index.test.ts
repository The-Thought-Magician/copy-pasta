import { describe, expect, it } from 'vitest'
import * as api from './index.ts'

describe('public API', () => {
  it('exports exactly the documented values', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'AGENT_CHANNEL',
        'AgentMessage',
        'CHUNK_SIZE',
        'FEATURES_HINT',
        'FileReceiver',
        'FileSender',
        'MAX_FILE_SIZE',
        'MAX_FRAME',
        'MAX_HISTORY',
        'MAX_PLAINTEXT',
        'MAX_PREVIEW',
        'MAX_TEXT',
        'MAX_URL',
        'PhoneMessage',
        'ProtocolError',
        'SYSTEM_HINT',
        'WINDOW',
        'agentPairing',
        'answerHello',
        'assertionSchema',
        'bytesEqual',
        'connChannel',
        'decodeFrame',
        'decodeMessage',
        'decodeToAgent',
        'decodeToConn',
        'encodeControlFrame',
        'encodeMessage',
        'encodeOffer',
        'encodeToAgent',
        'encodeToConn',
        'exportIdentity',
        'fromBase64Url',
        'fromUtf8',
        'generateIdentity',
        'historyIdSchema',
        'importIdentity',
        'pairChallenge',
        'pairCode',
        'parseHello',
        'parseLink',
        'parseOffer',
        'phonePairing',
        'randomBytes',
        'randomId',
        'registrationSchema',
        'sha256',
        'signToken',
        'startPhone',
        'toBase64Url',
        'toHex',
        'unlockChallenge',
        'utf8',
        'verifyToken',
      ].sort(),
    )
  })

  it('exports working functions', async () => {
    expect(api.toBase64Url(api.utf8('foo'))).toBe('Zm9v')
    expect(new api.ProtocolError('x')).toBeInstanceOf(Error)
    expect(api.MAX_FRAME).toBe(307200)
    expect(api.CHUNK_SIZE).toBe(262144)
    expect(api.MAX_FILE_SIZE).toBe(104857600)
    expect(api.WINDOW).toBe(4)
    expect(api.MAX_TEXT).toBe(65536)
    const token = await api.signToken('0123456789abcdef0123456789abcdef', {
      sub: 'device:a',
      exp: 10,
    })
    expect(await api.verifyToken('0123456789abcdef0123456789abcdef', token, 1)).toEqual({
      sub: 'device:a',
      exp: 10,
    })
  })
})
