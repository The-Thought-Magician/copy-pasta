import { readFile } from 'node:fs/promises'
import http from 'node:http'
import type { Socket } from 'node:net'
import { extname, join, normalize } from 'node:path'
import { pathToFileURL } from 'node:url'

const { PORT, DIST, RELAY, ICE, HEADERS } = process.env
if (!PORT || !DIST || !RELAY || !ICE || !HEADERS) throw new Error('missing settings')

const headers: Record<string, string> = JSON.parse(HEADERS)
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}

const relay: http.Server = (await import(pathToFileURL(RELAY).href)).default
const ice: http.RequestListener = (await import(pathToFileURL(ICE).href)).default
const sockets = new Set<Socket>()
let dieAt = Infinity
let base = 0

const total = () =>
  [...sockets].reduce((sum, socket) => sum + socket.bytesRead + socket.bytesWritten, 0)

// A relay that dies at once, in the middle of a transfer, as a crashed function would.
process.on('message', (message: { dieAfter: number }) => {
  base = total()
  dieAt = message.dieAfter
  setInterval(() => {
    if (total() - base >= dieAt) process.kill(process.pid, 'SIGKILL')
  }, 1)
})

const server = http.createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname
  if (path === '/api/ice') return ice(req, res)
  const file = normalize(join(DIST, path === '/' ? 'index.html' : path))
  const body = file.startsWith(DIST) ? await readFile(file).catch(() => undefined) : undefined
  const cache = path === '/sw.js' ? { 'Cache-Control': 'no-cache' } : {}
  res.writeHead(body ? 200 : 404, {
    ...headers,
    ...cache,
    'Content-Type': types[extname(file)] ?? 'application/octet-stream',
  })
  res.end(req.method === 'HEAD' ? undefined : body)
})

server.on('upgrade', (req, socket, head) => {
  if (new URL(req.url ?? '/', 'http://x').pathname !== '/api/ws') {
    socket.destroy()
    return
  }
  sockets.add(socket as Socket)
  socket.once('close', () => sockets.delete(socket as Socket))
  relay.emit('upgrade', req, socket, head)
})

server.listen(Number(PORT), '127.0.0.1', () => console.log('web listening'))
