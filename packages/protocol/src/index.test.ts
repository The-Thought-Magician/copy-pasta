import { describe, expect, it } from 'vitest'
import * as api from './index.ts'

describe('public API', () => {
  it('exports exactly the documented values', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'ACTIONS',
        'AGENT_CHANNEL',
        'AgentMessage',
        'CHUNK_SIZE',
        'DEFAULT_MODES',
        'FEATURE_APPROVE_VERIFY',
        'approveChallenge',
        'FEATURE_APPROVE',
        'FEATURE_NOTIFY',
        'MAX_ASKS',
        'MAX_DETAIL_TEXT',
        'PUSH_KINDS',
        'PUSH_MODES',
        'pushModes',
        'pushSubscription',
        'FEATURES_HINT',
        'FEATURE_ACTIVITY',
        'FEATURE_DEVICES',
        'FEATURE_DIRECT',
        'FEATURE_MANAGE',
        'FEATURE_TERM_OWNER',
        'FileReceiver',
        'FileSender',
        'KEY_NAMES',
        'MAX_ACTIVITY',
        'MAX_DETAIL',
        'MAX_DEVICES',
        'MAX_FILE_SIZE',
        'MAX_FRAME',
        'MAX_HISTORY',
        'MAX_PATH',
        'MAX_PLAINTEXT',
        'MAX_PREVIEW',
        'MAX_SCREEN_HEIGHT',
        'MAX_SCREEN_PARTS',
        'MAX_SCREEN_WIDTH',
        'MAX_SCROLL',
        'MAX_TEXT',
        'MAX_TYPED',
        'MAX_URL',
        'MODIFIERS',
        'PLACES',
        'PhoneMessage',
        'ProtocolError',
        'SCREEN_PART',
        'STUN_DEFAULT',
        'SYSTEM_HINT',
        'WINDOW',
        'agentPairing',
        'answerHello',
        'assertionSchema',
        'bytesEqual',
        'connChannel',
        'createDirectLink',
        'createPaths',
        'createReassembler',
        'decodeFrame',
        'decodeMessage',
        'decodeToAgent',
        'decodeToConn',
        'describeAction',
        'encodeControlFrame',
        'encodeMessage',
        'encodeOffer',
        'encodeToAgent',
        'encodeToConn',
        'exportIdentity',
        'fetchIceServers',
        'fromBase64Url',
        'fromUtf8',
        'generateIdentity',
        'historyIdSchema',
        'importIdentity',
        'isPath',
        'pairChallenge',
        'pairCode',
        'parseHello',
        'parseLink',
        'parseOffer',
        'phonePairing',
        'randomBytes',
        'randomId',
        'registrationSchema',
        'sdpFingerprint',
        'sha256',
        'signToken',
        'splitFrame',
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
