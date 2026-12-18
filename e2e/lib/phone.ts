import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  type Browser,
  type BrowserContext,
  type CDPSession,
  chromium,
  type Page,
} from 'playwright-core'
import { launch, type Proc, stop } from './procs.ts'
import { freePort, until } from './util.ts'

const CHROME = ['/usr/bin/google-chrome', '/opt/google/chrome/chrome']

export type Chrome = { browser: Browser; proc: Proc; close(): Promise<void> }

export async function startChrome(base: string): Promise<Chrome> {
  const profile = join(base, 'chrome')
  const home = join(base, 'chrome-home')
  rmSync(profile, { recursive: true, force: true })
  mkdirSync(home, { recursive: true })
  const port = await freePort()
  const executable = CHROME.find((path) => existsSync(path))
  if (!executable) throw new Error('Google Chrome is not installed')
  const proc = launch(
    executable,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-dev-shm-usage',
      '--password-store=basic',
      '--mute-audio',
      // The laptop program is on this machine: let the data channel use its real address, not a hidden one.
      '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--allow-loopback-in-peer-connection',
      'about:blank',
    ],
    { env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: 'C.UTF-8' } },
  )
  await until('chrome debug port', 20_000, async () =>
    fetch(`http://127.0.0.1:${port}/json/version`).then(
      (r) => r.ok,
      () => false,
    ),
  ).catch((error: Error) => {
    throw new Error(`${error.message}\n${proc.output()}`)
  })
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  return {
    browser,
    proc,
    async close() {
      await browser.close().catch(() => undefined)
      await stop(proc)
    },
  }
}

export type Log = { type: string; text: string; at: number; url: string }

export type Phone = {
  page: Page
  context: BrowserContext
  cdp: CDPSession
  errors: Log[]
  sockets: { opened: number }
  /** Console errors from a failed WebSocket are expected while the relay is down. */
  outage: { open: boolean }
  close(): Promise<void>
}

export async function openPhone(chrome: Chrome, origin: string): Promise<Phone> {
  const context = await chrome.browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: 'light',
    acceptDownloads: true,
  })
  // Keeps the data channels of the page so that a test can close one.
  await context.addInitScript(() => {
    const channels: RTCDataChannel[] = []
    ;(window as unknown as { __channels: RTCDataChannel[] }).__channels = channels
    const make = RTCPeerConnection.prototype.createDataChannel
    RTCPeerConnection.prototype.createDataChannel = function (...args) {
      const channel = make.apply(this, args)
      channels.push(channel)
      return channel
    }
  })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  const errors: Log[] = []
  const outage = { open: false }
  const sockets = { opened: 0 }
  page.on('console', (message) => {
    if (message.type() === 'error' && !outage.open) {
      errors.push({
        type: 'console',
        text: message.text(),
        at: Date.now(),
        url: message.location().url,
      })
    }
  })
  page.on('pageerror', (error) =>
    errors.push({ type: 'pageerror', text: error.message, at: Date.now(), url: '' }),
  )
  page.on('websocket', () => {
    sockets.opened += 1
  })
  await page.goto(`${origin}/`)
  return {
    page,
    context,
    cdp,
    errors,
    sockets,
    outage,
    async close() {
      await context.close()
    },
  }
}
