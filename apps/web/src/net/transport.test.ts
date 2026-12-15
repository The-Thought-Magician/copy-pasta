import { describe, expect, it, vi } from 'vitest'
import { webSocketTransport } from './transport.ts'

class FakeSocket {
  static last: FakeSocket
  readyState = 0
  binaryType = ''
  sent: Uint8Array[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null
  url: string
  protocols: string[]
  constructor(url: string, protocols: string[]) {
    this.url = url
    this.protocols = protocols
    FakeSocket.last = this
  }
  send(data: Uint8Array) {
    this.sent.push(data)
  }
  close() {
    this.closed = true
  }
}

function setup() {
  const handlers = { onOpen: vi.fn(), onMessage: vi.fn(), onClose: vi.fn() }
  const open = webSocketTransport('wss://host/api/ws', FakeSocket as unknown as typeof WebSocket)
  const transport = open('tok.en', handlers)
  return { handlers, transport, socket: FakeSocket.last }
}

describe('webSocketTransport', () => {
  it('opens with the cp.v1 subprotocol and the token, never in the URL', () => {
    const { socket } = setup()
    expect(socket.url).toBe('wss://host/api/ws')
    expect(socket.protocols).toEqual(['cp.v1', 'tok.en'])
    expect(socket.binaryType).toBe('arraybuffer')
  })

  it('reports open, binary messages and the close code', () => {
    const { socket, handlers } = setup()
    socket.onopen?.()
    socket.onmessage?.({ data: new Uint8Array([1, 2]).buffer })
    socket.onclose?.({ code: 4404 })
    expect(handlers.onOpen).toHaveBeenCalledOnce()
    expect(handlers.onMessage).toHaveBeenCalledWith(new Uint8Array([1, 2]))
    expect(handlers.onClose).toHaveBeenCalledWith(4404)
  })

  it('ignores text messages', () => {
    const { socket, handlers } = setup()
    socket.onmessage?.({ data: 'hello' })
    expect(handlers.onMessage).not.toHaveBeenCalled()
  })

  it('sends only while the socket is open', () => {
    const { socket, transport } = setup()
    transport.send(new Uint8Array([1]))
    expect(socket.sent).toEqual([])
    socket.readyState = 1
    transport.send(new Uint8Array([2]))
    expect(socket.sent).toEqual([new Uint8Array([2])])
  })

  it('stops reporting after close()', () => {
    const { socket, transport, handlers } = setup()
    transport.close()
    expect(socket.closed).toBe(true)
    socket.onmessage?.({ data: new ArrayBuffer(1) })
    socket.onclose?.({ code: 1000 })
    expect(handlers.onMessage).not.toHaveBeenCalled()
    expect(handlers.onClose).not.toHaveBeenCalled()
  })
})
