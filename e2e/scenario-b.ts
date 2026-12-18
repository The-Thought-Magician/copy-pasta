import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { noBrowserErrors } from './lib/checks.ts'
import { FAKE_HEIGHT, FAKE_WIDTH } from './lib/fake-screen.ts'
import { startBAgent } from './lib/link.ts'
import { type Chrome, openPhone, type Phone } from './lib/phone.ts'
import { stop } from './lib/procs.ts'
import { startStack } from './lib/stack.ts'
import {
  connected,
  diagnose,
  fingers,
  focusClear,
  heading,
  type Point,
  seen,
  shot,
  slide,
  startPairing,
} from './lib/ui.ts'
import { sleep, step, until } from './lib/util.ts'

const MB = 1024 * 1024
const SYSTEM32 = '/mnt/c/Windows/System32'
const POWERSHELL = `${SYSTEM32}/WindowsPowerShell/v1.0/powershell.exe`
const UNICODE = 'Grüße, 世界! Ünïcödé ✓ 🎉\nsecond line\ttab'
const GUID = (n: number) => `{0000000${n}-0000-4000-8000-00000000000${n}}`
const LONG_WORDS = Array.from({ length: 400 }, (_, n) => `word${n}`).join(' ')
const MULTILINE = 'first line\r\n\r\nthird line after a blank one\r\n\tindented fourth'
const NO_SPACES = 'u'.repeat(300)
const PASSWORD = `p@ss w0rd!'"$\`\\é`
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

function makeFile(dir: string, name: string, size: number): string {
  const path = join(dir, name)
  writeFileSync(path, randomBytes(size))
  return path
}

const item = (page: Page, name: string) => page.locator('li.transfer').filter({ hasText: name })

async function landed(downloads: string, name: string, want: string): Promise<void> {
  const path = join(downloads, name)
  await until(`${name} in Downloads`, 60_000, () => existsSync(path) && sha(path) === want)
}

export async function scenarioB(chrome: Chrome): Promise<void> {
  const stack = await startStack('b')
  const downloads = join(stack.home, 'Downloads')
  const work = join(stack.home, 'work')
  mkdirSync(downloads)
  mkdirSync(work)
  for (const name of ['Documents', 'Desktop', 'home']) mkdirSync(join(stack.home, name))
  writeFileSync(join(stack.home, 'Documents', 'my notes.txt'), 'x')
  const agent = await startBAgent(stack, downloads)
  const ask = agent.ask
  let phone: Phone | undefined
  let second: Phone | undefined
  try {
    phone = await openPhone(chrome, stack.web.origin)
    const { page, context } = phone
    await page.getByRole('button', { name: 'Continue in the browser' }).click()
    await ask('pair')
    const offer = await agent.event('offer')
    await startPairing(page, String(offer.code))
    await agent.event('confirm')
    await heading(page, 'Locked')
    await page.getByRole('button', { name: 'Unlock' }).click()
    await connected(page, hostname())
    step('paired and unlocked against the real agent modules')

    await shot(phone, 'clipboard-top-bar', '.topbar')
    await page.getByRole('tab', { name: 'More' }).click()
    const statusLine = page.locator('.more-line')
    await until(
      'battery and uptime under More',
      10_000,
      async () => (await statusLine.innerText().catch(() => '')) === '34% · charging · up 2 d',
    )
    await shot(phone, 'more-status')
    await focusClear(page, page.getByRole('button', { name: 'Forget this laptop' }))
    await page.getByRole('tab', { name: 'Clipboard' }).click()
    step('More: battery, charging and Windows uptime from the fake PowerShell')

    // The direct path: the phone offers a WebRTC data channel to the agent on this machine, and the session moves to it.
    const badge = page.locator('.topbar-state')
    const pathNow = async () => (await badge.getAttribute('data-path').catch(() => '')) ?? ''
    const wsFrames = { count: 0 }
    await phone.cdp.send('Network.enable')
    phone.cdp.on('Network.webSocketFrameSent', () => wsFrames.count++)
    phone.cdp.on('Network.webSocketFrameReceived', () => wsFrames.count++)
    const roundTrip = async (text: string) => {
      await ask('clip.set', { text, secret: false })
      await page.getByRole('button', { name: 'Get from laptop' }).click()
      await until(
        `"${text}" on the phone`,
        10_000,
        async () =>
          (await page
            .locator('.received pre')
            .innerText()
            .catch(() => '')) === text,
      )
    }
    await until('the Direct badge', 30_000, async () => (await pathNow()) === 'Direct')
    await shot(phone, 'path-badge-direct', '.topbar')
    const framesBefore = wsFrames.count
    await roundTrip('over the data channel')
    assert.equal(
      wsFrames.count,
      framesBefore,
      'no relay frames while the data channel carries the session',
    )
    step('direct path: the badge says Direct and a clipboard round trip uses no relay frames')

    await page.evaluate(() =>
      (window as unknown as { __channels: RTCDataChannel[] }).__channels[0]?.close(),
    )
    await until('the Relay badge', 30_000, async () => (await pathNow()) === 'Relay')
    await roundTrip('back on the relay')
    assert.ok(wsFrames.count > framesBefore, 'the relay carries the session again')
    await shot(phone, 'path-badge-relay', '.topbar')
    step('the data channel closes: the session carries on over the relay, same session')

    const link = page.getByLabel('Link to open')
    const openLink = page.getByRole('button', { name: 'Open on laptop' })
    const target = 'https://example.com/a?b=1&c=2%20d#frag'
    await link.fill('example.com/no-scheme')
    await openLink.click()
    await page.getByRole('alert').filter({ hasText: 'Only web links' }).waitFor({ timeout: 10_000 })
    assert.deepEqual(await ask<string[]>('links'), [])
    await link.fill(target)
    await openLink.click()
    await page.getByText('Opened on the laptop.').waitFor({ timeout: 10_000 })
    assert.deepEqual(await ask<string[]>('links'), [target])
    assert.equal(await link.inputValue(), '')
    await shot(phone, 'clipboard-open-link', 'h2:has-text("Open on laptop")')
    step('open on laptop: a refused link is not sent, a valid one reaches rundll32 untouched')

    const typed = page.getByLabel('Text to send')
    const clip = () => ask<{ text: string; secret: boolean }>('clip.get')
    await typed.fill(UNICODE)
    await page.getByRole('button', { name: 'Send to laptop' }).click()
    await until('text on the laptop clipboard', 10_000, async () => (await clip()).text === UNICODE)
    assert.equal((await clip()).secret, false)
    await page.getByRole('switch', { name: 'Password' }).check()
    await typed.fill(PASSWORD)
    await page.getByRole('button', { name: 'Send to laptop' }).click()
    await until(
      'password on the laptop clipboard',
      10_000,
      async () => (await clip()).text === PASSWORD,
    )
    assert.equal((await clip()).secret, true)
    await until(
      'the password field to clear',
      10_000,
      async () => (await typed.inputValue()) === '',
    )
    await page.getByRole('switch', { name: 'Password' }).uncheck()
    step('clipboard to the laptop: Unicode text and a password marked secret')

    const shown = () => page.locator('.received pre').innerText()
    await ask('clip.set', { text: UNICODE, secret: false })
    await page.getByRole('button', { name: 'Get from laptop' }).click()
    await until('Unicode text on the phone', 10_000, async () => (await shown()) === UNICODE)
    await ask('clip.set', { text: PASSWORD, secret: true })
    await page.getByRole('button', { name: 'Get from laptop' }).click()
    await until('masked password', 10_000, async () => (await shown()) === '••••••••')
    await page.getByRole('button', { name: 'Show', exact: true }).click()
    assert.equal(await shown(), PASSWORD)
    step('clipboard from the laptop: Unicode text and a masked password')

    const now = Date.now()
    const history = [
      { id: GUID(1), kind: 'text', at: now - 1000, text: UNICODE },
      { id: GUID(2), kind: 'image', at: now - 2000, text: '' },
      { id: GUID(3), kind: 'text', at: now - 3000, text: MULTILINE },
      { id: GUID(4), kind: 'text', at: now - 4000, text: LONG_WORDS },
      { id: GUID(5), kind: 'text', at: now - 5000, text: NO_SPACES },
    ]
    const historyCalls = () => ask<number>('history.calls')
    const rows = page.locator('ul.history li')
    await ask('history.set', { enabled: true, items: history })
    assert.equal(await historyCalls(), 0)
    await page.getByRole('button', { name: 'Show history' }).click()
    await until('five history rows', 10_000, async () => (await rows.count()) === 5)
    assert.equal(await historyCalls(), 1)
    assert.match(await rows.nth(0).innerText(), /Grüße, 世界! Ünïcödé ✓ 🎉/)
    assert.match(await rows.nth(1).innerText(), /Image/)
    assert.equal(await rows.nth(1).getByRole('button').count(), 0, 'an image can be opened')
    assert.match(await rows.nth(3).innerText(), /word0 word1 .*…$/)
    const preview = await rows.nth(3).locator('.history-preview').innerText()
    assert.ok(preview.length <= 201, 'the preview is not cut at 200 characters')
    await shot(phone, 'clipboard-history', '.history-box')
    step('history list: Unicode, multi-line, long and image items, newest first')

    await rows.nth(2).getByRole('button').click()
    const full = page.locator('.history-text')
    await full.waitFor({ timeout: 10_000 })
    assert.equal(await full.textContent(), MULTILINE)
    await shot(phone, 'clipboard-history-item', '.history-box')
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const box = page.locator('.history-box')
    await box.getByRole('button', { name: 'Copy' }).click()
    await box.getByText('Copied.').waitFor({ timeout: 10_000 })
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), MULTILINE)
    await page.getByRole('button', { name: 'Back to list' }).click()
    await rows.nth(3).getByRole('button').click()
    await full.waitFor({ timeout: 10_000 })
    assert.equal(await full.textContent(), LONG_WORDS)
    await page.getByRole('button', { name: 'Back to list' }).click()
    step('history item: whole text, copied to the phone clipboard')

    await ask('history.set', { enabled: false, items: [] })
    await page.getByRole('button', { name: 'Refresh' }).click()
    await seen(
      page,
      'Clipboard history is off in Windows. Turn it on in Settings, System, Clipboard.',
    )
    assert.equal(await rows.count(), 0)
    await shot(phone, 'clipboard-history-off', '.history-box')
    await ask('history.set', { enabled: true, items: history })
    await page.getByRole('button', { name: 'Refresh' }).click()
    await until('history back after Refresh', 10_000, async () => (await rows.count()) === 5)
    step('history turned off in Windows, then back on, with Refresh')

    const before = await historyCalls()
    await page.getByRole('button', { name: 'Lock', exact: true }).click()
    await heading(page, 'Locked')
    assert.equal(
      await page.getByText('Grüße').count(),
      0,
      'history text stayed in the page after the lock',
    )
    assert.equal(await rows.count(), 0)
    await sleep(1000)
    assert.equal(await historyCalls(), before, 'the laptop read its history for a locked phone')
    await page.getByRole('button', { name: 'Unlock' }).click()
    await connected(page, hostname())
    assert.equal(await rows.count(), 0, 'the list came back after unlocking')
    await page.getByRole('button', { name: 'Show history' }).waitFor()
    assert.equal(await historyCalls(), before, 'unlocking read the history by itself')
    step('a locked phone shows no history and the laptop reads none; unlocking brings none back')

    await page.getByRole('tab', { name: 'Screen' }).click()
    type Desk = {
      shots: number
      plays: number[][]
      state: string
      explorer: string[]
      files: string[]
      unlocks: number
      looks: { monitor: number; live: boolean }[]
      frames: number
      same: number
    }
    const desk = () => ask<Desk>('desk')
    const img = page.getByRole('img', { name: 'The laptop screen' })
    await img.waitFor({ timeout: 20_000 })
    assert.equal((await desk()).shots, 1)
    assert.deepEqual(
      await img.evaluate((e: HTMLImageElement) => [e.naturalWidth, e.naturalHeight]),
      [FAKE_WIDTH, FAKE_HEIGHT],
      'the picture did not arrive whole',
    )
    await page.getByRole('button', { name: 'Got it' }).waitFor({ timeout: 10_000 })
    await shot(phone, 'screen-tab')
    await page.getByRole('button', { name: 'Got it' }).click()
    await shot(phone, 'screen-tab-picture')
    step(
      'screen tab: the fake picture arrives in parts and fills the room, with the tip shown once',
    )

    const handset: Phone = phone
    const pad = page.getByRole('region', { name: 'Laptop screen' })
    const padCentre = async (): Promise<Point> => {
      const box = (await pad.boundingBox()) ?? { x: 0, y: 0, width: 1, height: 1 }
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    const menuItem = async (name: string) => {
      await page.getByRole('button', { name: 'More screen actions' }).click()
      await page.getByRole('menuitem', { name, exact: true }).click()
    }
    const tapAt = async (...points: Point[]) => {
      await fingers(handset, 'touchStart', points)
      await fingers(handset, 'touchEnd', [])
    }

    // The pointer starts in the middle of the picture, and a tap clicks where it is: the middle of the whole virtual desktop.
    const across = (n: number, of: number) => Math.min(65535, Math.round(((n + 0.5) * 65536) / of))
    const middle = [
      across(Math.floor(FAKE_WIDTH / 2), FAKE_WIDTH),
      across(Math.floor(FAKE_HEIGHT / 2), FAKE_HEIGHT),
    ] as const
    await tapAt(await padCentre())
    await until(
      'the click reached the desktop',
      10_000,
      async () => (await desk()).plays.length === 1,
    )
    assert.deepEqual((await desk()).plays[0], [0, ...middle, 1, 2, 0, 1, 4, 0])
    await until('live frames reached the phone', 10_000, async () => (await desk()).frames >= 1)
    assert.equal((await desk()).shots, 1, 'the phone took a picture after the click, live is on')
    step('a one-finger tap clicks at the pointer; the live view shows the result')

    const text = 'a+b ^c %d ~e {f} é 🎉'
    await page.getByRole('button', { name: 'Keyboard' }).click()
    await page.keyboard.insertText(text)
    await until(
      'the text reached the desktop',
      10_000,
      async () => (await desk()).plays.length === 2,
    )
    assert.deepEqual(
      (await desk()).plays[1],
      [...text].flatMap((c) =>
        [...c].length === 1 && c.length === 1
          ? [4, c.charCodeAt(0), 0]
          : [4, c.charCodeAt(0), 0, 4, c.charCodeAt(1), 0],
      ),
    )
    step('typed text is sent as Unicode units, with + ^ % ~ { } left alone')

    await page.getByRole('button', { name: 'Ctrl', exact: true }).click()
    await page.getByRole('button', { name: 'Shift', exact: true }).click()
    await page.getByRole('button', { name: 'Esc', exact: true }).click()
    await until(
      'the keys reached the desktop',
      10_000,
      async () => (await desk()).plays.length === 3,
    )
    assert.deepEqual(
      (await desk()).plays[2],
      [3, 0xa2, 0, 3, 0xa0, 0, 3, 0x1b, 0, 3, 0x1b, 2, 3, 0xa0, 2, 3, 0xa2, 2],
    )
    await page.getByRole('button', { name: 'Win', exact: true }).click()
    await page.keyboard.insertText('e')
    await until('Win+E reached the desktop', 10_000, async () => (await desk()).plays.length === 4)
    assert.deepEqual((await desk()).plays[3], [3, 0x5b, 1, 3, 0x45, 0, 3, 0x45, 2, 3, 0x5b, 3])
    step('Ctrl+Shift+Esc and Win+E go out with the modifiers held around the key')

    await page.getByRole('button', { name: 'Keyboard' }).click()
    const here = async () => (await desk()).plays.length
    const wheel = across(Math.floor(FAKE_HEIGHT / 2), FAKE_HEIGHT)
    assert.ok(wheel > 0)

    // Two fingers tapping together are a right click at the pointer.
    const centre = await padCentre()
    const base = await here()
    await tapAt({ x: centre.x - 30, y: centre.y }, { x: centre.x + 30, y: centre.y })
    await until('the right click', 10_000, async () => (await here()) === base + 1)
    assert.deepEqual((await desk()).plays[base], [0, ...middle, 1, 8, 0, 1, 0x10, 0])
    step('a two-finger tap is a right click at the pointer')

    // Two fingers moving up are the wheel, three notches for about 140 pixels.
    const twoFingers = [
      { x: centre.x - 30, y: centre.y + 70 },
      { x: centre.x + 30, y: centre.y + 70 },
    ]
    await fingers(handset, 'touchStart', twoFingers)
    await slide(
      handset,
      twoFingers,
      twoFingers.map((point) => ({ x: point.x, y: point.y - 140 })),
    )
    await fingers(handset, 'touchEnd', [])
    await until('the wheel notches', 10_000, async () => (await here()) >= base + 4)
    const wheels = (await desk()).plays.slice(base + 1)
    assert.deepEqual(
      wheels,
      wheels.map(() => [0, ...middle, 2, -120, 0]),
    )
    assert.equal(wheels.length, 3)
    step('a two-finger drag scrolls the wheel, a notch for each 40 pixels')

    // A tap, then a touch that stays down and moves, is a drag from the pointer.
    const afterWheel = await here()
    await tapAt(centre)
    await fingers(handset, 'touchStart', [centre])
    await sleep(350)
    await slide(handset, [centre], [{ x: centre.x + 80, y: centre.y }])
    await fingers(handset, 'touchEnd', [])
    await until('the drag', 10_000, async () => (await here()) === afterWheel + 1)
    const dragged = (await desk()).plays[afterWheel] ?? []
    assert.deepEqual(dragged.slice(0, 9), [0, ...middle, 1, 2, 0, 5, 60, 0])
    assert.deepEqual(dragged.slice(-3), [1, 4, 0])
    assert.ok(
      (dragged.at(-6) ?? 0) > middle[0],
      'the drag did not end to the right of where it began',
    )
    step('double-tap and hold, then moving, drags from the pointer')

    // Two fingers moving apart zoom the picture, and Zoom reset puts it back.
    const stage = () =>
      page.evaluate(() => document.querySelector<HTMLElement>('.desk-stage')?.style.transform ?? '')
    const near = [
      { x: centre.x - 20, y: centre.y },
      { x: centre.x + 20, y: centre.y },
    ]
    await fingers(handset, 'touchStart', near)
    await slide(handset, near, [
      { x: centre.x - 70, y: centre.y },
      { x: centre.x + 70, y: centre.y },
    ])
    await fingers(handset, 'touchEnd', [])
    await until('the picture zoomed', 10_000, async () => !(await stage()).includes('scale(1)'))
    assert.equal(await here(), afterWheel + 1, 'a pinch sent input to the laptop')
    await shot(phone, 'screen-pinch')
    await menuItem('Zoom reset')
    assert.match(await stage(), /scale\(1\)/)
    step('a pinch zooms the picture on the phone only, and Zoom reset puts it back')

    // The menu has the same actions as buttons.
    await menuItem('Right click at pointer')
    await until(
      'the right click from the menu',
      10_000,
      async () => (await here()) === afterWheel + 2,
    )
    step('the menu offers the gestures as buttons')

    await menuItem('Open a folder or file')
    await page.getByRole('button', { name: 'Documents', exact: true }).click()
    await until(
      'Explorer opened Documents',
      10_000,
      async () => (await desk()).explorer.length === 1,
    )
    assert.equal(
      (await desk()).explorer[0],
      `C:\\wsl${join(stack.home, 'Documents').replaceAll('/', '\\')}`,
    )
    const wanted = join(stack.home, 'Documents', 'my notes.txt')
    await page.getByLabel('Path to open').fill(wanted)
    await page.getByRole('button', { name: 'Open path' }).click()
    await until('the file was opened', 10_000, async () => (await desk()).files.length === 1)
    assert.equal((await desk()).files[0], `C:\\wsl${wanted.replaceAll('/', '\\')}`)
    await until(
      'the path field to clear',
      10_000,
      async () => (await page.getByLabel('Path to open').inputValue()) === '',
    )
    await page.getByLabel('Path to open').fill(join(stack.home, 'missing'))
    await page.getByRole('button', { name: 'Open path' }).click()
    await page
      .getByRole('alert')
      .filter({ hasText: 'nothing at that path' })
      .waitFor({ timeout: 10_000 })
    assert.equal((await desk()).files.length, 1)
    assert.deepEqual(await ask<string[]>('links'), [target], 'a path was opened as a link')
    await page.keyboard.press('Escape')
    step('Open: a known folder in Explorer, a file by its default app, a missing path refused')

    await menuItem('Unlock laptop')
    await page
      .getByRole('status')
      .filter({ hasText: 'The laptop is unlocked.' })
      .waitFor({ timeout: 10_000 })
    assert.equal((await desk()).unlocks, 1)
    step('Unlock laptop asks the helper once, and the phone sends no PIN')

    await ask('desk.state', { reply: 'locked' })
    await menuItem('Refresh')
    await page.getByRole('alert').filter({ hasText: 'locked' }).waitFor({ timeout: 10_000 })
    await tapAt(await padCentre())
    await page.getByRole('alert').filter({ hasText: 'locked' }).waitFor({ timeout: 10_000 })
    await shot(phone, 'screen-locked')
    await ask('desk.state', { reply: 'ok' })
    await menuItem('Refresh')
    await page.getByRole('alert').waitFor({ state: 'detached', timeout: 10_000 })
    step('a locked laptop is said in plain words, for the screen and for input')

    await menuItem('Zoom in')
    await shot(phone, 'screen-zoom')
    await menuItem('Zoom reset')

    await page.getByRole('button', { name: 'Lock', exact: true }).click()
    await heading(page, 'Locked')
    assert.equal(await img.count(), 0, 'the picture stayed in the page after the lock')
    const shots = (await desk()).shots
    await page.getByRole('button', { name: 'Unlock' }).click()
    await connected(page, hostname())
    // The Screen tab is still the open tab, so it reads the screen again, once, after the unlock.
    await img.waitFor({ timeout: 20_000 })
    assert.equal((await desk()).shots, shots + 1)
    step('lock drops the picture from the page; unlocking reads it again once')

    // Two monitors and the live view, from the fake worker. The Live button was turned off by the locked laptop above.
    const monitorGroup = page.getByRole('group', { name: 'Monitor' })
    await monitorGroup.waitFor({ timeout: 10_000 })
    assert.equal(await monitorGroup.getByRole('button').count(), 3)
    assert.equal(
      await page.getByRole('button', { name: 'All' }).getAttribute('aria-pressed'),
      'true',
      'the whole desktop is the first choice',
    )
    const viewed = async () =>
      (await ask<{ action: string; detail: string }[]>('activity')).filter(
        (entry) => entry.action === 'screen.viewed' && entry.detail.startsWith('live '),
      ).length
    const sessionsBefore = await viewed()
    const liveFramesBefore = (await desk()).frames
    await page.getByRole('button', { name: 'Live', exact: true }).click()
    await until('live frames again', 20_000, async () => (await desk()).frames > liveFramesBefore)
    await shot(phone, 'screen-live')
    step('the Live button starts the live view; frames reach the phone')

    // The screen does not change: the laptop polls and sends nothing. Then it changes: one frame.
    await until('a quiet screen', 10_000, async () => (await desk()).same >= 2)
    const quiet = (await desk()).frames
    await sleep(1500)
    assert.equal((await desk()).frames, quiet, 'frames went out while the screen did not change')
    await ask('desk.change')
    await until('a frame after the change', 10_000, async () => (await desk()).frames > quiet)
    step('live view sends a frame only when the screen changed')

    await page.getByRole('button', { name: 'Monitor 2', exact: true }).click()
    await until('live frames of monitor 2', 10_000, async () =>
      (await desk()).looks.some((look) => look.live && look.monitor === 2),
    )
    assert.equal(
      await page
        .getByRole('button', { name: 'Monitor 2', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    )
    assert.equal(
      await page.evaluate(() =>
        Object.entries(localStorage)
          .filter(([key]) => key.startsWith('copy-pasta:monitor:'))
          .map(([, value]) => value)
          .join(),
      ),
      '2',
      'the choice was not remembered for this laptop',
    )
    await shot(phone, 'screen-monitor-2')
    // A tap clicks at the pointer, in the middle of the monitor, which sits left of the main one.
    const mx = Math.floor(FAKE_WIDTH / 2)
    const my = Math.floor(FAKE_HEIGHT / 2)
    const placed = (n: number, start: number, extent: number, size: number, whole: number) =>
      Math.min(65535, Math.round(((start + ((n + 0.5) * extent) / size) * 65536) / whole))
    const expected = [
      0,
      placed(mx, 0, 1280, FAKE_WIDTH, 3200),
      placed(my, 0, 720, FAKE_HEIGHT, 1080),
      1,
      2,
      0,
      1,
      4,
      0,
    ]
    // The taps follow the frame that the phone showed last, so the first ones may still use the old picture.
    await until('a tap placed on monitor 2', 20_000, async () => {
      await tapAt(await padCentre())
      await sleep(400)
      return JSON.stringify((await desk()).plays.at(-1)) === JSON.stringify(expected)
    })
    step('Monitor 2: only that monitor is watched, remembered, and taps land on it')

    await page.getByRole('button', { name: 'All', exact: true }).click()
    await until(
      'live frames of the whole desktop again',
      10_000,
      async () => (await desk()).looks.at(-1)?.monitor === 0,
    )
    assert.equal(await viewed(), sessionsBefore, 'switching monitor ended the live view')
    await page.getByRole('button', { name: 'Monitor 1' }).click()
    await menuItem('Refresh')
    await until('a single picture of monitor 1', 10_000, async () =>
      (await desk()).looks.some((look) => !look.live && look.monitor === 1),
    )
    step('All and Monitor 1 work, and Refresh still takes one picture of the chosen monitor')

    await page.getByRole('tab', { name: 'Files' }).click()
    await until(
      'one log entry for the live view',
      10_000,
      async () => (await viewed()) === sessionsBefore + 1,
    )
    const polls = (await desk()).looks.length
    await sleep(1500)
    assert.equal(
      (await desk()).looks.length,
      polls,
      'the laptop kept watching after the tab changed',
    )
    const [entry] = (await ask<{ action: string; detail: string }[]>('activity')).filter(
      (e) => e.action === 'screen.viewed' && e.detail.startsWith('live '),
    )
    assert.match(entry?.detail ?? '', /^live \d+ s$/)
    step('leaving the tab stops the live view, with one log entry for the whole view')

    await page.getByRole('tab', { name: 'Files' }).click()
    const input = page.locator('input[type=file]')
    const sentOk = (name: string) =>
      item(page, name).getByText('Sent', { exact: true }).waitFor({ timeout: 90_000 })
    const receive = async (name: string, want: string, mayAccept = true) => {
      const row = item(page, name)
      const accept = row.getByRole('button', { name: `Accept ${name}` })
      await until(`${name} received`, 90_000, async () => {
        if (await row.getByText('Received', { exact: true }).count()) return true
        if (await accept.count()) {
          assert.equal(mayAccept, true, `${name} asked to be accepted again after the reconnect`)
          await accept.click()
        }
        return false
      })
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        row.getByRole('button', { name: `Save ${name}` }).click(),
      ])
      const out = join(work, `saved-${name}`)
      await download.saveAs(out)
      assert.equal(sha(out), want, `${name} arrived damaged`)
    }

    const up = makeFile(work, 'up-5mb.bin', 5 * MB + 123)
    await input.setInputFiles(up)
    await sentOk('up-5mb.bin')
    await landed(downloads, 'up-5mb.bin', sha(up))
    const down = makeFile(work, 'down-5mb.bin', 5 * MB + 321)
    await ask('send-file', { path: down })
    await receive('down-5mb.bin', sha(down))
    await shot(phone, 'files-transfers')
    step('a 5 MB file each way, hashes equal')

    // The next two tests kill the relay in the middle of a transfer, so they must run on the relay.
    await ask('direct', { enabled: false })
    await page.evaluate(() =>
      (window as unknown as { __channels: RTCDataChannel[] }).__channels.at(-1)?.close(),
    )
    await until('the Relay badge', 30_000, async () => (await pathNow()) === 'Relay')
    phone.outage.open = true
    const resumeUp = makeFile(work, 'resume-up.bin', 5 * MB + 7)
    await stack.web.armDeath(2 * MB)
    await input.setInputFiles(resumeUp)
    await stack.web.restartAfterDeath()
    assert.equal(
      existsSync(join(downloads, 'resume-up.bin')),
      false,
      'the file was already complete when the relay died',
    )
    await sentOk('resume-up.bin')
    await landed(downloads, 'resume-up.bin', sha(resumeUp))
    step('phone to laptop file resumes after the relay died in the middle')

    const resumeDown = makeFile(work, 'resume-down.bin', 5 * MB + 9)
    await stack.web.armDeath(2 * MB)
    await ask('send-file', { path: resumeDown })
    await item(page, 'resume-down.bin')
      .getByRole('button', { name: 'Accept resume-down.bin' })
      .click()
    await stack.web.restartAfterDeath()
    assert.equal(
      await item(page, 'resume-down.bin').getByText('Received', { exact: true }).count(),
      0,
      'the file was already complete when the relay died',
    )
    await receive('resume-down.bin', sha(resumeDown), false)
    await connected(page, hostname())
    phone.outage.open = false
    step('laptop to phone file resumes after the relay died in the middle')

    await ask('direct', { enabled: true })
    await until(
      'the Direct badge after the reconnect',
      60_000,
      async () => (await pathNow()) === 'Direct',
    )
    step('the data channel comes back on its own with the new session')

    const pair = [makeFile(work, 'two-a.bin', 2 * MB), makeFile(work, 'two-b.bin', 2 * MB + 5)]
    await input.setInputFiles(pair)
    await sentOk('two-a.bin')
    await sentOk('two-b.bin')
    await landed(downloads, 'two-a.bin', sha(pair[0] ?? ''))
    await landed(downloads, 'two-b.bin', sha(pair[1] ?? ''))
    const back = [makeFile(work, 'back-a.bin', 2 * MB), makeFile(work, 'back-b.bin', 2 * MB + 5)]
    await Promise.all(back.map((path) => ask('send-file', { path })))
    await receive('back-a.bin', sha(back[0] ?? ''))
    await receive('back-b.bin', sha(back[1] ?? ''))
    step('two files at once each way')

    await page.getByRole('tab', { name: 'More' }).click()
    const recorded = () => ask<{ file: string; args: string[]; input?: string }[]>('power')
    const buttons: [string, { file: string; args: string[] }][] = [
      ['Shut down', { file: `${SYSTEM32}/shutdown.exe`, args: ['/s', '/t', '5'] }],
      ['Restart', { file: `${SYSTEM32}/shutdown.exe`, args: ['/r', '/t', '5'] }],
      ['Sleep', { file: POWERSHELL, args: ['-NoProfile', '-NonInteractive', '-Command', '-'] }],
      ['Hibernate', { file: `${SYSTEM32}/shutdown.exe`, args: ['/h'] }],
      ['Lock screen', { file: `${SYSTEM32}/rundll32.exe`, args: ['user32.dll,LockWorkStation'] }],
    ]
    const dialog = page.getByRole('alertdialog')
    for (const [label, want] of buttons) {
      const row = page.getByRole('button', { name: 'Power…', exact: true })
      await until('Power enabled', 10_000, () => row.isEnabled())
      await row.click()
      const sheet = page.getByRole('dialog', { name: /^Power — / })
      if (label === 'Shut down') await shot(phone, 'more-power-sheet')
      await sheet.getByRole('button', { name: new RegExp(`^${label}`) }).click()
      if (label === 'Shut down') await shot(phone, 'power-dialog')
      await dialog.getByRole('button', { name: label, exact: true }).click()
      const count = buttons.findIndex(([name]) => name === label) + 1
      await until(`${label} recorded`, 10_000, async () => (await recorded()).length === count)
      const { input: script, ...call } = (await recorded())[count - 1] ?? { file: '', args: [] }
      assert.deepEqual(call, want)
      if (label === 'Sleep')
        assert.match(
          script ?? '',
          /SendMessage\(\[IntPtr\]0xffff, 0x0112, \[IntPtr\]0xF170, \[IntPtr\]2\)/,
        )
      else assert.equal(script, undefined)
    }
    step('all five power buttons ran their exact commands')

    const powerSheet = async (label: string) => {
      await page.getByRole('button', { name: 'Power…', exact: true }).click()
      await page
        .getByRole('dialog', { name: /^Power — / })
        .getByRole('button', { name: new RegExp(`^${label}`) })
        .click()
    }
    await powerSheet('Shut down')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await powerSheet('Restart')
    await page.keyboard.press('Escape')
    await sleep(2000)
    assert.equal((await recorded()).length, 5, 'a cancelled dialog sent a command')
    step('cancelling a power dialog sends nothing')

    await seen(page, 'The laptop screen is locked.')

    // The share menu: the service worker takes a POST to /share, keeps it, and the app offers one tap.
    const share = async (fields: Record<string, string>, file?: { name: string; body: string }) => {
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
      const kind = await page.evaluate(
        async ([values, upload]) => {
          const form = new FormData()
          for (const [key, value] of Object.entries(values)) form.set(key, value)
          if (upload) form.append('files', new File([upload.body], upload.name))
          const reply = await fetch('/share', { method: 'POST', body: form, redirect: 'manual' })
          return reply.type
        },
        [fields, file ?? null] as const,
      )
      assert.equal(kind, 'opaqueredirect', 'the service worker answers the share itself')
      await page.goto(`${stack.web.origin}/`)
      await page.getByRole('dialog', { name: 'Send to laptop' }).waitFor({ timeout: 20_000 })
    }
    const sheet = page.getByRole('dialog', { name: 'Send to laptop' })
    await page.getByRole('button', { name: 'Lock', exact: true }).click()
    await heading(page, 'Locked')
    await share({ text: UNICODE })
    await shot(phone, 'share-sheet')
    assert.equal((await clip()).text, PASSWORD, 'nothing is sent before the tap')
    await sheet.getByRole('button', { name: 'Copy to laptop clipboard' }).click()
    await sheet.getByText('Copied to the laptop clipboard.').waitFor({ timeout: 30_000 })
    // Windows keeps line ends as CR LF.
    assert.equal((await clip()).text.replace(/\r\n/g, '\n'), UNICODE)
    await sheet.getByRole('button', { name: 'Done' }).click()
    await page.reload()
    await connected(page, hostname())
    assert.equal(await sheet.count(), 0, 'a sent share is gone after a reload')
    step('share menu: text waits for one tap, unlocks first, then reaches the laptop clipboard')

    await share({ text: 'look at this https://example.com/shared?x=1' })
    await sheet.getByRole('button', { name: 'Open on laptop' }).click()
    await sheet.getByText('Opened on the laptop.').waitFor({ timeout: 30_000 })
    assert.equal((await ask<string[]>('links')).at(-1), 'https://example.com/shared?x=1')
    step('share menu: a shared link opens on the laptop')

    const body = 'a shared file\n'.repeat(500)
    await share({}, { name: 'shared.txt', body })
    await sheet.getByRole('button', { name: 'Send the file' }).click()
    await sheet.getByText(/^Sending 1 of 1/).waitFor({ timeout: 30_000 })
    await landed(downloads, 'shared.txt', createHash('sha256').update(body).digest('hex'))
    step('share menu: a shared file lands in Downloads, hashes equal')
    await sheet.getByRole('button', { name: 'Done' }).click()

    const stored = <T = string>(key: string) =>
      page.evaluate(
        (name) =>
          new Promise<T>((resolve, reject) => {
            const open = indexedDB.open('copy-pasta', 1)
            open.onerror = () => reject(open.error)
            open.onsuccess = () => {
              const get = open.result.transaction('device').objectStore('device').get(name)
              get.onsuccess = () => resolve(get.result as T)
              get.onerror = () => reject(get.error)
            }
          }),
        key,
      )
    // A second laptop record (a copy of the first) shows the switcher and a real switch.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('copy-pasta', 1)
          open.onerror = () => reject(open.error)
          open.onsuccess = () => {
            const tx = open.result.transaction('device', 'readwrite')
            const table = tx.objectStore('device')
            const get = table.get('laptops')
            get.onsuccess = () => {
              const list = get.result as { id: string; host: string }[]
              table.put(
                [...list, { ...list[0], id: 'second', host: 'LAPTOP-EXAMPLE-TWO' }],
                'laptops',
              )
            }
            tx.oncomplete = () => resolve()
            tx.onerror = () => reject(tx.error)
          }
        }),
    )
    await page.reload()
    await connected(page, hostname())
    const switcher = page.getByRole('button', { name: /Change laptop/ })
    await switcher.click()
    await shot(phone, 'laptop-switcher-open')
    await page.getByRole('button', { name: 'LAPTOP-EXAMPLE-TWO' }).click()
    await until(
      'the other laptop to be selected',
      10_000,
      async () => (await stored('selected')) === 'second',
    )
    await connected(page, hostname())
    await shot(phone, 'laptop-switcher-connected')
    await page.getByRole('tab', { name: 'More' }).click()
    await page.getByRole('button', { name: 'Forget this laptop' }).click()
    await page.getByRole('button', { name: 'Forget', exact: true }).click()
    await connected(page, hostname())
    await until(
      'only one laptop left',
      10_000,
      async () => (await stored<unknown[]>('laptops')).length === 1,
    )
    step(
      'several laptops: the switcher lists both, a switch reconnects, Forget removes only one (the second record is a copy: one agent answers both)',
    )

    // A second phone pairs, so that there is an owner and a device that is not.
    second = await openPhone(chrome, stack.web.origin)
    const other = second.page
    await other.getByRole('button', { name: 'Continue in the browser' }).click()
    await ask('pair')
    await startPairing(other, String((await agent.event('offer')).code))
    await agent.event('confirm')
    await heading(other, 'Locked')
    await other.getByRole('button', { name: 'Unlock' }).click()
    await connected(other, hostname())
    step('a second phone is paired and unlocked')

    const openDevices = async (p: Page) => {
      await p.getByRole('tab', { name: 'More' }).click()
      await p.getByRole('button', { name: 'Devices and activity' }).click()
      await p.getByRole('region', { name: 'Devices' }).waitFor()
      await p.locator('.device').first().waitFor()
    }
    const devicesOf = (p: Page) => p.locator('.device')
    const manage = (p: Page, label: string) =>
      p.locator('.device').getByRole('button', { name: new RegExp(`^${label} `) })
    await openDevices(page)
    await until('both phones listed', 10_000, async () => (await devicesOf(page).count()) === 2)
    const first = devicesOf(page).nth(0)
    const next = devicesOf(page).nth(1)
    assert.match(await first.innerText(), /This device/)
    assert.match(await first.innerText(), /Owner/)
    assert.match(await first.innerText(), /Online, unlocked/)
    assert.match(await next.innerText(), /Online, unlocked/)
    assert.doesNotMatch(await next.innerText(), /This device|Owner/)
    assert.equal(await manage(page, 'Disconnect').count(), 1)
    assert.equal(await manage(page, 'Remove').count(), 1)
    assert.equal(await first.getByRole('button').count(), 0, 'the owner can act on itself')
    await shot(phone, 'devices-owner')
    step('the owner sees Disconnect and Remove for the other phone only')

    await openDevices(other)
    await until(
      'both phones listed on the second phone',
      10_000,
      async () => (await devicesOf(other).count()) === 2,
    )
    assert.match(await devicesOf(other).nth(1).innerText(), /This device/)
    assert.equal(await other.locator('.device').getByRole('button').count(), 0)
    await shot(second, 'devices-member')
    step('a phone that is not the owner sees no Disconnect and no Remove')

    const entries = page.locator('.activity-item')
    await until('activity entries', 10_000, async () => (await entries.count()) >= 4)
    const logText = await page.locator('.activity-list').innerText()
    assert.match(logText, /connected/)
    assert.match(logText, /unlocked/)
    assert.match(logText, /read the clipboard/)
    assert.match(logText, /received a file \(/)
    assert.match(logText, /opened a link \(example\.com\)/)
    assert.match(logText, /power action \(shutdown\)/)
    assert.doesNotMatch(logText, /up-5mb|resume-up|Grüße|p@ss|a\?b=1/)
    assert.doesNotMatch(logText, /status/i)
    await shot(phone, 'devices-activity', '.activity-list')
    const all = await entries.count()
    const filter = page.getByLabel('Show activity of')
    await filter.selectOption({ index: 2 })
    await until('only the second phone in the list', 10_000, async () => {
      const count = await entries.count()
      return count > 0 && count < all
    })
    assert.doesNotMatch(await page.locator('.activity-list').innerText(), /power action/)
    await filter.selectOption({ index: 0 })
    await until('all entries again', 10_000, async () => (await entries.count()) === all)
    const logged = await ask<{ action: string; detail: string }[]>('activity')
    assert.ok(logged.some((entry) => entry.action === 'power' && entry.detail === 'shutdown'))
    assert.ok(!JSON.stringify(logged).includes('up-5mb'), 'a file name reached the log')
    step('the activity list shows what the phones did, filtered by device, with no contents')

    const ids = (await ask<{ id: string; owner: boolean }[]>('devices')).map((d) => d.id)
    assert.equal(await ask('owner', { device: ids[1] }), true)
    await page.getByRole('button', { name: 'Refresh' }).click()
    await until('the first phone loses the buttons', 10_000, async () => {
      const marked = await devicesOf(page).nth(1).innerText()
      return /Owner/.test(marked) && (await manage(page, 'Remove').count()) === 0
    })
    await other.getByRole('button', { name: 'Refresh' }).click()
    await until(
      'the second phone gets the buttons',
      10_000,
      async () => (await manage(other, 'Remove').count()) === 1,
    )
    assert.equal(await ask('owner', { device: ids[0] }), true)
    await page.getByRole('button', { name: 'Refresh' }).click()
    await other.getByRole('button', { name: 'Refresh' }).click()
    await until(
      'the first phone is the owner again',
      10_000,
      async () => (await manage(page, 'Remove').count()) === 1,
    )
    await until(
      'the second phone loses the buttons',
      10_000,
      async () => (await manage(other, 'Remove').count()) === 0,
    )
    step('copypasta owner moves the buttons to the other phone and back')

    await manage(page, 'Disconnect').click()
    await shot(phone, 'devices-confirm')
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
    assert.equal((await ask<{ unlocked: boolean }[]>('devices'))[1]?.unlocked, true)
    await manage(page, 'Disconnect').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click()
    await heading(other, 'Locked')
    assert.equal((await ask<{ unlocked: boolean }[]>('devices'))[1]?.unlocked, false)
    await other.getByRole('button', { name: 'Unlock' }).click()
    await connected(other, hostname())
    step('Disconnect asks first, then the other phone must unlock again')

    await page.getByRole('button', { name: 'Refresh' }).click()
    await manage(page, 'Remove').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
    await until('one phone left', 10_000, async () => (await devicesOf(page).count()) === 1)
    assert.equal((await ask<unknown[]>('devices')).length, 1)
    await heading(other, 'This laptop no longer accepts this phone', 90_000)
    step('Remove forgets the other phone, which is told it is no longer accepted')

    noBrowserErrors(phone)
  } catch (error) {
    await diagnose(phone, 'b')
    console.error(`agent output:\n${agent.proc.output()}`)
    throw error
  } finally {
    await second?.close().catch(() => undefined)
    await phone?.close().catch(() => undefined)
    await stop(agent.proc)
    await stack.stop()
  }
}
