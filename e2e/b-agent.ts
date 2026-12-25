import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { randomBytes, toBase64Url } from '@copy-pasta/protocol'
import { Redis } from 'ioredis'
import * as datachannel from 'node-datachannel'
import { openActivity } from '../apps/agent/src/activity.ts'
import { createAgent } from '../apps/agent/src/agent.ts'
import { createBus, retryDelay } from '../apps/agent/src/bus.ts'
import { createClipboard, POWERSHELL } from '../apps/agent/src/clipboard.ts'
import { createWindowsDesktop } from '../apps/agent/src/desktop.ts'
import { createDownloadsFinder } from '../apps/agent/src/downloads.ts'
import { createFastDesktop } from '../apps/agent/src/fastdesktop.ts'
import {
  createHelper,
  createHelperDesktop,
  createHelperState,
  HELPER_EXE,
} from '../apps/agent/src/helper.ts'
import { createInbox } from '../apps/agent/src/inbox.ts'
import { createWindowsLinks } from '../apps/agent/src/links.ts'
import { makeLogger } from '../apps/agent/src/log.ts'
import { openSource } from '../apps/agent/src/outbox.ts'
import { openOwner } from '../apps/agent/src/owner.ts'
import { createWindowsPaths } from '../apps/agent/src/paths.ts'
import { createPower } from '../apps/agent/src/power.ts'
import { createRtcHost, type DirectHost } from '../apps/agent/src/rtc.ts'
import type { Run } from '../apps/agent/src/run.ts'
import { createWindowsStatus } from '../apps/agent/src/status.ts'
import { loadConfig, loadIdentity, openDevices, rpIdOf } from '../apps/agent/src/store.ts'
import type { Terminals } from '../apps/agent/src/terminals.ts'
import { realTimers } from '../apps/agent/src/timers.ts'
import { webauthn } from '../apps/agent/src/webauthn.ts'
import type { Worker } from '../apps/agent/src/worker.ts'
import { FAKE_DESKTOP, FAKE_HEIGHT, FAKE_JPEG, FAKE_WIDTH } from './lib/fake-screen.ts'

// The real agent modules with Windows replaced: the clipboard lives in memory, power commands are recorded,
// and the Downloads folder is a temporary one. Terminals are not part of this run.
const dir = join(process.env.HOME ?? '', '.config', 'copy-pasta')
const downloadsDir = process.env.DOWNLOADS ?? ''
const log = makeLogger((line) => process.stderr.write(`${line}\n`))

let clip = { text: '', secret: false }
type HistoryItem = { id: string; kind: 'text' | 'image' | 'other'; at: number; text: string }
let history: { enabled: boolean; items: HistoryItem[]; calls: number } = {
  enabled: true,
  items: [],
  calls: 0,
}
let statusReply = '172800\n34 6\n'
const links: string[] = []
// What the fake Windows was asked to do on the desktop and in Explorer. No input is ever really sent.
const desk = {
  shots: 0,
  plays: [] as number[][],
  state: 'ok',
  explorer: [] as string[],
  files: [] as string[],
  // The fake Windows helper: it answers while `helper` is true, and it counts the unlocks it was asked for.
  helper: true,
  pin: true,
  unlocks: 0,
  // The fake Windows worker: what it was asked to look at, how often the screen changed, and how many polls found nothing new.
  version: 0,
  looks: [] as { monitor: number; live: boolean }[],
  frames: 0,
  same: 0,
}
const root = dirname(process.env.DOWNLOADS ?? '')
const power: { file: string; args: readonly string[]; input?: string }[] = []
const done = { code: 0, stdout: '', stderr: '' }

const b64 = (text: string) => Buffer.from(text).toString('base64')

function historyReply(input: string): string {
  history.calls += 1
  if (!history.enabled) return 'off\n'
  const wanted = input.match(/\$_\.Id -eq '([^']*)'/)?.[1]
  if (wanted === undefined) {
    const lines = history.items.map(
      (item) =>
        `${item.id} ${item.kind} ${item.at} ${item.kind === 'text' ? b64(item.text.slice(0, 201)) : ''}`,
    )
    return `ok\n${lines.join('\n')}\n`
  }
  const found = history.items.find((item) => item.id === wanted)
  if (!found) return 'gone\n'
  return found.kind === 'text' ? `ok\n${b64(found.text)}\n` : 'not_text\n'
}

// The helper's client mode: the same replies as the real one, with a picture and input recorded like the PowerShell fake.
// While the desktop is not `ok` it says it is not there, so the plain PowerShell path (and its locked messages) is used.
function helperReply(input: string): string {
  const request = JSON.parse(input) as { op: string; ops?: number[] }
  if (!desk.helper || desk.state !== 'ok') return JSON.stringify({ ok: false, code: 'unavailable' })
  switch (request.op) {
    case 'status':
      return JSON.stringify({ ok: true, pin: desk.pin })
    case 'capture':
      desk.shots += 1
      return JSON.stringify({
        ok: true,
        desktop: 'Default',
        left: 0,
        top: 0,
        desktopWidth: FAKE_DESKTOP.width,
        desktopHeight: FAKE_DESKTOP.height,
        width: FAKE_WIDTH,
        height: FAKE_HEIGHT,
        jpeg: FAKE_JPEG.toString('base64'),
      })
    case 'input':
      desk.plays.push(request.ops ?? [])
      return JSON.stringify({ ok: true })
    case 'unlock':
      desk.unlocks += 1
      return JSON.stringify({ ok: true, unlocked: true })
    default:
      return JSON.stringify({ ok: false, code: 'bad_request' })
  }
}

// The worker of the fast path with two monitors: the main one 1920 by 1080, and a smaller one to its left.
// A frame is a drawn picture that never changes; `version` says whether the screen changed.
const MONITORS = [
  { id: 1, left: 0, top: 0, width: 1920, height: 1080, primary: true, dpi: 96 },
  { id: 2, left: -1280, top: 0, width: 1280, height: 720, primary: false, dpi: 144 },
]
const VIRTUAL = { left: -1280, top: 0, width: 3200, height: 1080 }

function workerReply(request: {
  op: string
  monitor?: number
  since?: string
  quality?: number
  ops?: number[]
}) {
  if (request.op === 'monitors') return { ok: true, monitors: MONITORS }
  if (desk.state !== 'ok') return { ok: false, code: desk.state }
  if (request.op === 'front') return { ok: true, linux: false }
  if (request.op === 'input') {
    desk.plays.push(request.ops ?? [])
    return { ok: true }
  }
  const which = request.monitor ?? 0
  const area = which === 0 ? VIRTUAL : MONITORS[which - 1]
  if (!area) return { ok: false, code: 'no_monitor' }
  const live = request.quality !== undefined
  desk.looks.push({ monitor: which, live })
  const hash = `v${desk.version}-${which}`
  if (request.since === hash) {
    desk.same += 1
    return { ok: true, same: true, hash }
  }
  if (live) desk.frames += 1
  return {
    ok: true,
    hash,
    left: VIRTUAL.left,
    top: VIRTUAL.top,
    desktopWidth: VIRTUAL.width,
    desktopHeight: VIRTUAL.height,
    areaLeft: area.left,
    areaTop: area.top,
    areaWidth: area.width,
    areaHeight: area.height,
    width: FAKE_WIDTH,
    height: FAKE_HEIGHT,
    jpeg: FAKE_JPEG.toString('base64'),
  }
}
const fakeWorker: Worker = { call: async (request) => workerReply(request as never), close() {} }

const run: Run = async (file, args, options) => {
  const input = options?.input ?? ''
  if (file === HELPER_EXE) return { ...done, stdout: `${helperReply(input)}\n` }
  if (file === POWERSHELL) {
    if (input.includes('Win32_Battery')) return { ...done, stdout: statusReply }
    if (input.includes('GetHistoryItemsAsync')) return { ...done, stdout: historyReply(input) }
    const known = input.match(/NameSpace\('shell:(Downloads|Personal|Desktop)'\)/)?.[1]
    if (known) {
      const name = known === 'Personal' ? 'Documents' : known
      return { ...done, stdout: `C:\\Users\\e2e\\${name}\n` }
    }
    if (input.includes('CopyFromScreen')) {
      if (desk.state !== 'ok') return { ...done, stdout: `${desk.state}\n` }
      desk.shots += 1
      const size = `0 0 ${FAKE_DESKTOP.width} ${FAKE_DESKTOP.height} ${FAKE_WIDTH} ${FAKE_HEIGHT}`
      return {
        ...done,
        stdout: `ok\n${size}\n${FAKE_JPEG.length}\n${FAKE_JPEG.toString('base64')}\n`,
      }
    }
    const play = input.match(/\[CpWin\]::Play\(\[int\[\]\]@\(([-0-9,]*)\)\)/)
    if (play) {
      if (desk.state !== 'ok') return { ...done, stdout: `${desk.state}\n` }
      desk.plays.push((play[1] ?? '').split(',').filter(Boolean).map(Number))
      return { ...done, stdout: 'ok\n' }
    }
    if (input.includes('ContainsText()')) {
      const body = Buffer.from(clip.text).toString('base64')
      return { ...done, stdout: `${clip.secret ? 1 : 0}\n${body}\n` }
    }
    const set = input.match(/FromBase64String\('([A-Za-z0-9+/=]*)'\)/)
    if (set?.[1] !== undefined && input.includes('SetDataObject')) {
      const secret = input.includes("'ExcludeClipboardContentFromMonitorProcessing'")
      clip = { text: Buffer.from(set[1], 'base64').toString('utf8'), secret }
      return done
    }
    if (input.includes('SendMessage')) {
      power.push({ file, args, input })
      return done
    }
  }
  if (file === '/usr/bin/wslpath') {
    const [flag, path = ''] = args
    // A Windows path under C:\Users\e2e is a folder of the fake home; a Linux path becomes a drive path.
    if (flag === '-u') {
      const parts = path
        .replace(/^C:\\Users\\e2e\\?/, '')
        .split('\\')
        .filter(Boolean)
      return { ...done, stdout: `${join(root, ...parts)}\n` }
    }
    return { ...done, stdout: `C:\\wsl${path.replaceAll('/', '\\')}\n` }
  }
  if (file.endsWith('/explorer.exe')) {
    desk.explorer.push(String(args[0]))
    return { ...done, code: 1 }
  }
  if (file.endsWith('/rundll32.exe') && args[0] === 'url.dll,FileProtocolHandler') {
    const target = String(args[1])
    if (/^https?:/.test(target)) links.push(target)
    else desk.files.push(target)
    return done
  }
  if (file.endsWith('/shutdown.exe') || file.endsWith('/rundll32.exe')) {
    power.push({ file, args })
    return done
  }
  throw new Error(`unexpected command ${file}`)
}

const noTerminals: Terminals = {
  load: async () => undefined,
  list: () => [],
  owners: () => [],
  open: () => Promise.reject(new Error('no terminals in this run')),
  attach: () => Promise.reject(new Error('no terminals in this run')),
  read: () => Promise.reject(new Error('no terminals in this run')),
  line: () => Promise.reject(new Error('no terminals in this run')),
  paneSession: () => Promise.resolve(undefined),
  kill: () => Promise.reject(new Error('no terminals in this run')),
}

const config = await loadConfig(dir)
const devices = await openDevices(dir)
const identity = await loadIdentity(dir)
const owner = await openOwner(dir)
const activity = await openActivity(join(dir, 'activity.jsonl'), { now: Date.now, log })
const send = (message: object) => process.send?.(message)
let agent: ReturnType<typeof createAgent> | undefined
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
// The data channel can be switched off, so that a test of the relay (it dies in the middle of a transfer) uses the relay.
let directOn = true
const realHost = createRtcHost(datachannel)
const directHost: DirectHost = {
  accept(offer, servers, events) {
    if (!directOn) throw new Error('the direct path is switched off for this test')
    return realHost.accept(offer, servers, events)
  },
}
const downloads = createDownloadsFinder(run, [downloadsDir])
const inbox = createInbox({ downloads, timers: realTimers, log })
const helper = createHelper(run)
const helperState = createHelperState(helper)
agent = createAgent({
  identity,
  config,
  rpId: rpIdOf(config),
  host: hostname(),
  devices,
  owner,
  activity,
  terminals: noTerminals,
  clipboard: createClipboard(run),
  power: createPower({ run, wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }),
  laptop: {
    get features() {
      return [
        'status',
        'link',
        'screen',
        'input',
        'open.path',
        'screen.monitors',
        'screen.live',
        ...helperState.features(),
      ]
    },
    refresh: helperState.refresh,
    unlock: helperState.unlock,
    status: createWindowsStatus(run),
    links: createWindowsLinks(run),
    desktop: createHelperDesktop(helper, createFastDesktop(fakeWorker, createWindowsDesktop(run))),
    paths: createWindowsPaths({ run, home: join(root, 'home'), prefixes: [root] }),
  },
  inbox,
  direct: { host: directHost, fetch },
  openSource,
  verifier: webauthn,
  timers: realTimers,
  log,
  publish: (conn, message) => bus.send(conn, message),
  newId: () => toBase64Url(randomBytes(16)),
  maxConnections: 16,
})
inbox.start()
bus.start()

type Request = {
  id: number
  op: string
  text?: string
  secret?: boolean
  path?: string
  enabled?: boolean
  reply?: string
  items?: HistoryItem[]
  device?: string
}

async function handle(request: Request): Promise<unknown> {
  switch (request.op) {
    case 'pair': {
      await agent?.pair({
        show: (offer) => send({ event: 'offer', code: offer.code }),
        async confirm(info) {
          send({ event: 'confirm', ...info })
          return true
        },
      })
      return null
    }
    case 'clip.set':
      clip = { text: request.text ?? '', secret: request.secret ?? false }
      return null
    case 'clip.get':
      return clip
    case 'history.set':
      history = { ...history, enabled: request.enabled ?? true, items: request.items ?? [] }
      return null
    case 'history.calls':
      return history.calls
    case 'status.set':
      statusReply = request.reply ?? ''
      return null
    case 'devices':
      return agent?.devices()
    case 'owner':
      return agent?.setOwner(request.device ?? '')
    case 'activity':
      return agent?.activity()
    case 'links':
      return links
    case 'desk':
      return desk
    case 'desk.change':
      desk.version += 1
      return null
    case 'desk.state':
      desk.state = request.reply ?? 'ok'
      return null
    case 'power':
      return power
    case 'direct':
      directOn = request.enabled ?? true
      return null
    case 'send-file': {
      const job = await agent?.sendFile(request.path ?? '')
      void job?.done.then((result) => send({ event: 'file', name: job.name, result }))
      return { name: job?.name }
    }
    default:
      throw new Error(`unknown op ${request.op}`)
  }
}

process.on('message', (request: Request) => {
  handle(request).then(
    (value) => send({ id: request.id, ok: true, value }),
    (error: Error) => send({ id: request.id, ok: false, error: error.message }),
  )
})
const stop = () => {
  agent?.stop()
  datachannel.cleanup()
  void bus.stop().finally(() => process.exit(0))
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
send({ event: 'ready' })
