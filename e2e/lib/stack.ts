import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch, type Proc, stop, waitForOutput } from './procs.ts'
import { freePort, until } from './util.ts'

export const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const scratch = join(repo, '.scratch', 'e2e')
const webDir = join(repo, 'apps', 'web')
const SECRET = randomBytes(32).toString('base64url')

async function ping(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect(port, '127.0.0.1')
    socket.setTimeout(1000, () => socket.destroy())
    socket.once('connect', () => socket.write('PING\r\n'))
    socket.once('data', (data) => {
      socket.destroy()
      done(data.toString().startsWith('+PONG'))
    })
    socket.once('error', () => done(false))
    socket.once('close', () => done(false))
  })
}

/** A Unix socket path is limited to about 107 characters, and the worktree path is already 83. */
export function shortLink(real: string, name: string): string {
  const runtime = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}`
  const link = join(runtime, `cpe-${name}-${process.pid}`)
  rmSync(link, { force: true })
  symlinkSync(real, link)
  return link
}

export type Web = {
  port: number
  origin: string
  start(): Promise<void>
  restart(): Promise<void>
  armDeath(bytes: number): Promise<void>
  restartAfterDeath(): Promise<void>
  stop(): Promise<void>
}

export type Stack = {
  home: string
  tmux: string
  redisPort: number
  web: Web
  env: NodeJS.ProcessEnv
  stop(): Promise<void>
}

export async function startStack(name: string): Promise<Stack> {
  const real = join(scratch, `run-${name}`)
  rmSync(real, { recursive: true, force: true })
  mkdirSync(join(real, 'home', '.config'), { recursive: true, mode: 0o700 })
  mkdirSync(join(real, 'redis'), { recursive: true })
  const link = shortLink(real, name)
  const home = join(link, 'home')
  writeFileSync(join(home, '.zshrc'), '')

  const redisPort = await freePort()
  const redis = launch('/usr/bin/redis-server', [
    '--port',
    String(redisPort),
    '--bind',
    '127.0.0.1',
    '--save',
    '',
    '--appendonly',
    'no',
    '--dir',
    join(real, 'redis'),
  ])
  await until('redis', 10_000, () => ping(redisPort))

  const webPort = await freePort()
  const origin = `http://localhost:${webPort}`
  const vercel = JSON.parse(readFileSync(join(webDir, 'vercel.json'), 'utf8')) as {
    headers: { source: string; headers: { key: string; value: string }[] }[]
  }
  const headers = Object.fromEntries(
    (vercel.headers.find((entry) => entry.source === '/(.*)')?.headers ?? []).map((h) => [
      h.key,
      h.value,
    ]),
  )
  let server: Proc | undefined
  const web: Web = {
    port: webPort,
    origin,
    async start() {
      server = launch('node', [join(repo, 'e2e', 'lib', 'web-server.ts')], {
        ipc: true,
        env: {
          ...process.env,
          PORT: String(webPort),
          DIST: join(webDir, 'dist'),
          RELAY: join(webDir, '.vercel/output/functions/api/ws.func/index.mjs'),
          ICE: join(webDir, '.vercel/output/functions/api/ice.func/index.mjs'),
          // No network beyond this machine: no STUN server to ask, and no TURN server.
          ICE_STUN: 'none',
          HEADERS: JSON.stringify(headers),
          REDIS_URL: `redis://127.0.0.1:${redisPort}`,
          RELAY_SECRET: SECRET,
          APP_ORIGIN: origin,
        },
      })
      await waitForOutput(server, /web listening/, 15_000)
    },
    async restart() {
      if (server) await stop(server)
      await web.start()
    },
    async armDeath(bytes) {
      server?.child.send({ dieAfter: bytes })
    },
    async restartAfterDeath() {
      await server?.exited
      await web.start()
    },
    async stop() {
      if (server) await stop(server)
    },
  }
  await web.start()

  const config = { redisUrl: `redis://127.0.0.1:${redisPort}`, relaySecret: SECRET, origin }
  mkdirSync(join(home, '.config', 'copy-pasta'), { recursive: true, mode: 0o700 })
  writeFileSync(join(home, '.config', 'copy-pasta', 'config.json'), JSON.stringify(config), {
    mode: 0o600,
  })

  const tmux = join(dirname(link), `cpe-${name}-${process.pid}-tmux`)
  mkdirSync(tmux, { recursive: true, mode: 0o700 })
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    LANG: 'C.UTF-8',
    HOME: home,
    TMUX_TMPDIR: tmux,
    TERM: 'xterm-256color',
    COPYPASTA_TEST_PUSH: '1',
  }
  return {
    home,
    tmux,
    redisPort,
    web,
    env,
    async stop() {
      await web.stop()
      try {
        execFileSync('tmux', ['-L', 'copypasta', 'kill-server'], { env, stdio: 'ignore' })
      } catch {
        // no tmux server was started
      }
      await stop(redis)
      rmSync(link, { force: true })
      rmSync(tmux, { recursive: true, force: true })
      rmSync(real, { recursive: true, force: true })
    },
  }
}
