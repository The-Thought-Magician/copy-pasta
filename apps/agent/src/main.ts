#!/usr/bin/env node
import { existsSync, realpathSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir, hostname, release } from 'node:os'
import { join } from 'node:path'
import type { ReadStream } from 'node:tty'
import { fileURLToPath } from 'node:url'
import { randomBytes, toBase64Url } from '@copy-pasta/protocol'
import { Redis } from 'ioredis'
import { spawn } from 'node-pty'
import qrcode from 'qrcode-terminal'
import { openActivity } from './activity.ts'
import { type Agent, createAgent } from './agent.ts'
import { openHistoryStore, openRuleStore } from './approvestore.ts'
import { createBus, retryDelay } from './bus.ts'
import { askYesNo, runCli } from './cli.ts'
import { callControl, listenControl } from './control.ts'
import { createDdns, type FetchText } from './ddns.ts'
import { createGatewayReader } from './gateway.ts'
import { createHelperCtl } from './helperctl.ts'
import { createInbox } from './inbox.ts'
import { readRelaySecret, runInit } from './init.ts'
import { errorCode, makeLogger } from './log.ts'
import { openSource } from './outbox.ts'
import { openOwner } from './owner.ts'
import { readHidden } from './prompt.ts'
import { openPushStore } from './pushstore.ts'
import { readLine } from './readline.ts'
import { createRtcHost, type RtcLib } from './rtc.ts'
import { run } from './run.ts'
import { ensureDir, loadConfig, loadIdentity, openDevices, rpIdOf } from './store.ts'
import { buildSystem, detectOs } from './system.ts'
import { createTerminals, type SpawnPty } from './terminals.ts'
import { realTimers } from './timers.ts'
import { createTurnCtl } from './turnctl.ts'
import { ownTurn } from './turnlogin.ts'
import { webauthn } from './webauthn.ts'
import { fetchPost, loadVapid } from './webpush.ts'

const dir = join(homedir(), '.config', 'copy-pasta')
const socketPath = join(dir, 'control.sock')
const MAX_CONNECTIONS = 16

const log = makeLogger((line) => process.stderr.write(`${new Date().toISOString()} ${line}\n`))

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8')
}

function qr(text: string): string {
  let drawing = ''
  qrcode.generate(text, { small: true }, (code) => {
    drawing = code
  })
  return drawing
}

const FETCH_MS = 15_000
const MAX_REPLY = 4096

// One plain GET, no redirects, a short reply: for the address service and for Namecheap's dynamic DNS.
const fetchText: FetchText = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_MS), redirect: 'error' })
  return { status: response.status, text: (await response.text()).slice(0, MAX_REPLY) }
}

const spawnPty: SpawnPty = (file, args, options) => spawn(file, args, options)

// node-datachannel is a native module with a prebuilt binary; without it the laptop works as before, over the relay.
async function loadRtc(): Promise<(RtcLib & { cleanup(): void }) | undefined> {
  try {
    return (await import('node-datachannel')) as unknown as RtcLib & { cleanup(): void }
  } catch (error) {
    log('direct.unavailable', { code: errorCode(error) })
    return undefined
  }
}

async function serve(): Promise<void> {
  const rtc = await loadRtc()
  const os = detectOs({ platform: process.platform, release: release() })
  const system = buildSystem(os, {
    run,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    env: process.env,
    home: homedir(),
    uid: process.getuid?.() ?? -1,
    exists: existsSync,
  })
  await ensureDir(dir)
  const config = await loadConfig(dir)
  const identity = await loadIdentity(dir)
  const devices = await openDevices(dir)
  const owner = await openOwner(dir)
  const vapid = await loadVapid(dir)
  const pushStore = await openPushStore(dir)
  const approveRules = await openRuleStore(dir)
  const approveHistory = await openHistoryStore(dir)
  const activity = await openActivity(join(dir, 'activity.jsonl'), { now: Date.now, log })
  let agent: Agent | undefined
  const bus = createBus({
    timers: realTimers,
    createRedis: (role) =>
      new Redis(config.redisUrl, {
        enableOfflineQueue: role === 'sub',
        autoResubscribe: false,
        maxRetriesPerRequest: role === 'sub' ? null : 0,
        retryStrategy: retryDelay,
        connectTimeout: 10_000,
      }),
    log,
    onMessage: (message) => agent?.onBus(message),
    onDrop: () => agent?.onDrop(),
  })
  const inbox = createInbox({ downloads: system.downloads, timers: realTimers, log })
  const terminals = createTerminals({
    run,
    spawnPty,
    timers: realTimers,
    newId: () => toBase64Url(randomBytes(16)),
    log,
    onChange: () => agent?.terminalsChanged(),
    confPath: fileURLToPath(new URL('../tmux.conf', import.meta.url)),
    home: homedir(),
    env: process.env,
    commands: system.commands,
  })
  agent = createAgent({
    identity,
    config,
    rpId: rpIdOf(config),
    host: hostname(),
    devices,
    owner,
    activity,
    webpush: {
      vapid,
      store: pushStore,
      post: fetchPost,
      allowLocal: process.env.COPYPASTA_TEST_PUSH === '1',
    },
    approve: {
      rules: approveRules,
      history: approveHistory,
      fs: { home: homedir(), realpath: (path) => realpathSync.native(path) },
    },
    terminals,
    clipboard: system.clipboard,
    power: system.power,
    system: system.info,
    laptop: system.laptop,
    inbox,
    direct: rtc && { host: createRtcHost(rtc), fetch, turn: () => ownTurn(dir) },
    openSource,
    verifier: webauthn,
    timers: realTimers,
    log,
    publish: (conn, message) => bus.send(conn, message),
    newId: () => toBase64Url(randomBytes(16)),
    maxConnections: MAX_CONNECTIONS,
  })
  const control = await listenControl(socketPath, { agent, qr, log })
  await terminals.load()
  const stopSweeping = inbox.start()
  const stopDdns = createDdns({
    dir,
    fetchText,
    timers: realTimers,
    log,
    gateway: createGatewayReader(run),
  }).start()
  bus.start()
  log('agent.started', { os, devices: devices.list().length })

  await new Promise<void>((resolve) => {
    const stop = () => resolve()
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
  log('agent.stopping')
  agent.stop()
  system.laptop.close?.()
  stopSweeping()
  stopDdns()
  await bus.stop()
  await control.close()
  rtc?.cleanup()
}

const code = await runCli(process.argv.slice(2), {
  out: (text) => console.log(text),
  err: (text) => console.error(text),
  cwd: process.cwd(),
  readStdin,
  tmux: process.env.TMUX,
  stdinIsTty: process.stdin.isTTY === true,
  call: (request, io) => callControl(socketPath, request, io),
  ask: (info) =>
    askYesNo(info, {
      write: (text) => process.stdout.write(text),
      readLine: () => readLine(process.stdin),
    }),
  serve,
  init: () =>
    runInit({
      dir,
      tty: process.stdin.isTTY === true,
      write: (text) => process.stderr.write(text),
      readLine: () => readLine(process.stdin),
      readHidden: () =>
        readHidden(process.stdin as ReadStream, (text) => process.stderr.write(text)),
      readStdin,
    }),
  relaySecret: () => readRelaySecret(dir, process.stdout.isTTY === true),
  helper: async (action) => {
    if (detectOs({ platform: process.platform, release: release() }) !== 'wsl') {
      throw new Error('the Windows helper needs Windows with WSL')
    }
    return createHelperCtl({
      run,
      readSource: () =>
        readFile(fileURLToPath(new URL('../helper/CopyPastaHelper.cs', import.meta.url))),
      exists: existsSync,
    }).perform(action)
  },
  turn: async (request) => {
    const windows = ['install', 'uninstall', 'status', 'test'].includes(request.action)
    if (windows && detectOs({ platform: process.platform, release: release() }) !== 'wsl') {
      throw new Error('the TURN server runs as a Windows program and needs Windows with WSL')
    }
    await ensureDir(dir)
    return createTurnCtl({
      run,
      dir,
      readExe: () =>
        readFile(
          fileURLToPath(new URL('../../turn/dist/copypasta-turn.exe', import.meta.url)),
        ).catch(() => {
          throw new Error('The TURN server program is not built. Run: pnpm turn:build')
        }),
      exists: existsSync,
      writeFile: (path, bytes) => writeFile(path, bytes),
      stdoutIsTty: process.stdout.isTTY === true,
      stdinIsTty: process.stdin.isTTY === true,
      write: (text) => process.stderr.write(text),
      readHidden: () =>
        readHidden(process.stdin as ReadStream, (text) => process.stderr.write(text)),
      readStdin,
      readGateway: createGatewayReader(run),
    }).perform(request)
  },
  write: (text) => process.stdout.write(text),
})
process.exit(code)
