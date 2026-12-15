export type Transport = { send(bytes: Uint8Array<ArrayBuffer>): void; close(): void }
export type TransportHandlers = {
  onOpen(): void
  onMessage(bytes: Uint8Array): void
  onClose(code: number): void
}
export type OpenTransport = (token: string, handlers: TransportHandlers) => Transport

const OPEN = 1

export function webSocketTransport(url: string, Socket: typeof WebSocket): OpenTransport {
  return (token, handlers) => {
    const socket = new Socket(url, ['cp.v1', token])
    socket.binaryType = 'arraybuffer'
    socket.onopen = () => handlers.onOpen()
    socket.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) handlers.onMessage(new Uint8Array(event.data))
    }
    socket.onclose = (event) => handlers.onClose(event.code)
    return {
      send(bytes) {
        if (socket.readyState === OPEN) socket.send(bytes)
      },
      close() {
        socket.onopen = null
        socket.onmessage = null
        socket.onclose = null
        socket.close()
      },
    }
  }
}
