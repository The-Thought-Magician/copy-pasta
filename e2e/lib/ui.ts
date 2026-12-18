import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright-core'
import type { Phone } from './phone.ts'
import { scratch } from './stack.ts'
import { sleep, until } from './util.ts'

const SHOTS = join(scratch, 'screens')
const WAIT = 30_000

async function problems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = []
    const wide = innerWidth
    if (document.documentElement.scrollWidth > wide) found.push('the page scrolls sideways')
    const skip = '.xterm, .visually-hidden, [hidden], .desk-pad'
    for (const element of document.body.querySelectorAll('*')) {
      const box = element.getBoundingClientRect()
      if (box.width === 0 || element.closest(skip)) continue
      if (box.right > wide + 1)
        found.push(`<${element.tagName.toLowerCase()}> ends at ${Math.round(box.right)} of ${wide}`)
    }
    for (const button of document.querySelectorAll('button, label.btn, summary')) {
      if (button.closest(skip)) continue
      if (button.scrollWidth > button.clientWidth + 1) {
        found.push(`the text of "${button.textContent}" is wider than its button`)
      }
    }
    return found
  })
}

// The frame of the app: one top bar, one scrolling area, one tab bar, nothing behind the bars.
async function frame(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = []
    const app = document.querySelector('.app')
    if (!app) return found
    const high = innerHeight
    const wide = innerWidth
    const bar = document.querySelector('.topbar')
    const tabs = document.querySelector('.tabbar')
    const inside = (name: string, element: Element | null) => {
      if (!element) return found.push(`there is no ${name}`)
      const box = element.getBoundingClientRect()
      if (box.top < -0.5 || box.bottom > high + 0.5 || box.left < -0.5 || box.right > wide + 0.5)
        found.push(`the ${name} is not fully on screen`)
    }
    inside('top bar', bar)
    if (document.querySelector('.overlay, .sheet-layer')) {
      // A dialog or a sheet stays above the tab bar.
      if (tabs) {
        const box = tabs.getBoundingClientRect()
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        if (!top?.closest('.overlay, .sheet-layer')) found.push('the tab bar is above a dialog')
      }
      // A sheet rests on the bottom edge and does not outgrow the screen.
      const sheet = document.querySelector('.sheet')
      if (sheet) {
        const box = sheet.getBoundingClientRect()
        if (Math.abs(box.bottom - high) > 1)
          found.push(`the sheet ends at ${box.bottom} of ${high}`)
        if (box.top < 0) found.push('the sheet is taller than the screen')
        if (box.left < -0.5 || box.right > wide + 0.5)
          found.push('the sheet is wider than the screen')
      }
      return found
    }
    if (document.querySelector('.devices-screen')) return found
    if (document.documentElement.scrollHeight > high + 1 || scrollY !== 0)
      found.push(
        `the page scrolls (height ${document.documentElement.scrollHeight} of ${high}, at ${scrollY})`,
      )
    if (app.scrollHeight > app.clientHeight + 1) found.push('the app is taller than the screen')
    const panel = document.querySelector<HTMLElement>('.panel-area:not([hidden])')
    if (!panel || !bar) return found.concat('there is no panel')
    if (tabs) inside('tab bar', tabs)
    const floor = tabs ? tabs.getBoundingClientRect().top : high
    const ceiling = bar.getBoundingClientRect().bottom
    const panelBox = panel.getBoundingClientRect()
    if (panelBox.top < ceiling - 1 || panelBox.bottom > floor + 1)
      found.push('the panel reaches under a bar')
    const skip = '.xterm, [hidden], .visually-hidden, .desk-pad *, .term-text *, option'
    const items = [...panel.querySelectorAll('*')].filter((element) => {
      const box = element.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && !element.closest(skip)
    })
    panel.scrollTop = panel.scrollHeight
    const lowest = Math.max(...items.map((element) => element.getBoundingClientRect().bottom))
    if (lowest > floor + 1) found.push(`the end of the tab is behind the tab bar (${lowest})`)
    panel.scrollTop = 0
    const highest = Math.min(...items.map((element) => element.getBoundingClientRect().top))
    if (highest < ceiling - 1) found.push(`the top of the tab is behind the top bar (${highest})`)
    // One scroll container: the panel. Panes that show a long text or a picture on their own are the exception.
    const own = '.xterm-viewport, .term-text, .desk-pad, textarea'
    for (const element of items) {
      const style = getComputedStyle(element)
      const scrolls = ['auto', 'scroll'].includes(style.overflowY)
      if (scrolls && element.scrollHeight > element.clientHeight + 1 && !element.matches(own))
        found.push(
          `a scroll box inside the tab: <${element.tagName.toLowerCase()} class="${element.className}">`,
        )
    }
    return found
  })
}

export type Point = { x: number; y: number }

// Fingers on the screen, as the browser gets them from a real touch: all the points that are down, then all of them moved, then none.
export async function fingers(
  phone: Phone,
  type: 'touchStart' | 'touchMove' | 'touchEnd',
  points: Point[],
): Promise<void> {
  await phone.cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((point, index) => ({ x: point.x, y: point.y, id: index + 1 })),
  })
}

// Moves the fingers a little at a time, which is how a hand moves and how the page tells a scroll from a pinch.
export async function slide(phone: Phone, from: Point[], to: Point[], steps = 7): Promise<void> {
  for (let n = 1; n <= steps; n += 1) {
    const share = n / steps
    await fingers(
      phone,
      'touchMove',
      from.map((point, index) => ({
        x: point.x + ((to[index]?.x ?? point.x) - point.x) * share,
        y: point.y + ((to[index]?.y ?? point.y) - point.y) * share,
      })),
    )
    await sleep(30)
  }
}

async function layout(phone: Phone, name: string): Promise<void> {
  const { page } = phone
  const checks: [number, number, string | undefined][] = [
    [390, 844, undefined],
    [320, 844, undefined],
  ]
  // A terminal on screen would be fitted to a shorter screen, and its lines would move.
  if (!/^(terminal-|saved)/.test(name)) checks.push([320, 568, undefined])
  if (name.startsWith('clipboard') || name.startsWith('screen') || name.startsWith('path-badge'))
    checks.push([320, 844, '24px'])
  for (const [width, height, size] of checks) {
    await page.setViewportSize({ width, height })
    if (size)
      await page.evaluate((px) => document.documentElement.style.setProperty('font-size', px), size)
    await sleep(150)
    const found = [...(await problems(page)), ...(await frame(page))]
    if (size) await page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
    assert.deepEqual(found, [], `${name} at ${width}x${height}${size ? ` with ${size} text` : ''}`)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await sleep(150)
}

export async function shot(phone: Phone, name: string, scrollTo?: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true })
  await layout(phone, name)
  if (scrollTo) {
    await phone.page
      .locator(scrollTo)
      .evaluate((element) => element.scrollIntoView({ block: 'start' }))
    await sleep(150)
  }
  // The screen tab is also kept at the narrowest width, where the keys and buttons wrap the most.
  // The screens of the devices feature are kept at the narrowest width too.
  const widths =
    /^(screen|devices|share|laptop|saved|path-badge|ask-prompt|more)/.test(name) ||
    name === 'terminals-two'
      ? [390, 320]
      : [390]
  for (const width of widths) {
    await phone.page.setViewportSize({ width, height: 844 })
    await sleep(150)
    for (const scheme of ['light', 'dark'] as const) {
      await phone.page.emulateMedia({ colorScheme: scheme })
      const file = width === 390 ? `${name}-${scheme}.png` : `${name}-${width}-${scheme}.png`
      await phone.page.screenshot({ path: join(SHOTS, file) })
    }
  }
  await phone.page.setViewportSize({ width: 390, height: 844 })
  await phone.page.emulateMedia({ colorScheme: 'light' })
}

export async function seen(page: Page, text: string | RegExp, ms = WAIT): Promise<void> {
  await page.getByText(text).first().waitFor({ state: 'visible', timeout: ms })
}

export async function heading(page: Page, name: string | RegExp, ms = WAIT): Promise<void> {
  await page.getByRole('heading', { name }).first().waitFor({ state: 'visible', timeout: ms })
}

export async function connected(page: Page, host: string, ms = WAIT): Promise<void> {
  await page.locator('.topbar-state[data-path]').waitFor({ timeout: ms })
  await page.locator('.laptop-switch-name').filter({ hasText: host }).waitFor({ timeout: ms })
}

// A focused item is fully between the top bar and the tab bar, not hidden under either.
export async function focusClear(page: Page, target: Locator): Promise<void> {
  await target.focus()
  const found = await page.evaluate(() => {
    const element = document.activeElement
    if (!element) return 'nothing has focus'
    const box = element.getBoundingClientRect()
    const bar = document.querySelector('.topbar')?.getBoundingClientRect()
    const tabs = document.querySelector('.tabbar')?.getBoundingClientRect()
    if (bar && box.top < bar.bottom - 1) return `the focused item is under the top bar (${box.top})`
    if (tabs && box.bottom > tabs.top + 1)
      return `the focused item is under the tab bar (${box.bottom})`
    return ''
  })
  assert.equal(found, '', 'focused item hidden')
}

export function spaced(code: string): string {
  return code.replace(/\D/g, '')
}

export async function startPairing(page: Page, code: string): Promise<void> {
  await page.getByLabel('Pairing code').fill(code)
  await page.getByRole('button', { name: 'Pair', exact: true }).click()
}

export async function phoneCheckCode(page: Page): Promise<string> {
  const text = await page
    .locator('.check .code')
    .waitFor({ timeout: WAIT })
    .then(() => page.locator('.check .code').innerText())
  return spaced(text)
}

export async function screenLines(page: Page): Promise<string[]> {
  const text = await page.locator('.xterm-rows').innerText()
  return text.split('\n').map((line) => line.replace(/ /g, ' ').trimEnd())
}

export async function typeLine(page: Page, line: string): Promise<void> {
  await page.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type(line)
  await page.keyboard.press('Enter')
}

/** What an Android keyboard does for a letter: the text stays in a composition until it is committed. */
export async function compose(phone: Phone, text: string): Promise<void> {
  const end = [...text].length
  await phone.cdp.send('Input.imeSetComposition', {
    text,
    selectionStart: end,
    selectionEnd: end,
  })
}

export async function commitComposition(phone: Phone, text: string): Promise<void> {
  await phone.cdp.send('Input.insertText', { text })
}

export async function cancelComposition(phone: Phone): Promise<void> {
  await compose(phone, '')
}

export async function lineAppears(page: Page, wanted: string, ms = WAIT): Promise<void> {
  await until(`terminal line "${wanted}"`, ms, async () =>
    (await screenLines(page)).some((line) => line.trim() === wanted),
  )
}

export async function diagnose(phone: Phone | undefined, name: string): Promise<void> {
  if (!phone) return
  mkdirSync(SHOTS, { recursive: true })
  await phone.page.screenshot({ path: join(SHOTS, `failure-${name}.png`) }).catch(() => undefined)
  const text = await phone.page
    .locator('body')
    .innerText()
    .catch(() => '')
  console.error(`phone shows:\n${text}\nbrowser errors: ${JSON.stringify(phone.errors)}`)
}

export async function terminalLooksRight(page: Page): Promise<void> {
  const helper = page.locator('.xterm-helper-textarea')
  const shows = await helper.evaluate((e) => getComputedStyle(e).opacity !== '0')
  assert.equal(shows && (await helper.isVisible()), false, 'the helper textarea shows as a box')
  assert.equal(
    await page.locator('.xterm-char-measure-element').first().isVisible(),
    false,
    'the measuring row shows',
  )
  const term = await page.locator('.term').boundingBox()
  const row = await page.locator('.xterm-rows > div').first().boundingBox()
  assert.ok(
    term && row && Math.abs(row.y - term.y) <= 4,
    `the first row is not at the top: ${row?.y} vs ${term?.y}`,
  )
}

export async function numbers(page: Page): Promise<number[]> {
  return (await screenLines(page))
    .filter((line) => /^\d+$/.test(line.trim()))
    .map((line) => Number(line))
}

async function swipe(phone: Phone, direction: 'back' | 'forward'): Promise<void> {
  const box = await phone.page.locator('.term').boundingBox()
  assert.ok(box)
  const x = box.x + box.width / 2
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
    phone.cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: y === undefined ? [] : [{ x, y }],
    })
  const top = box.y + 20
  const bottom = box.y + box.height - 20
  const path: number[] = []
  for (let y = top; y < bottom; y += 40) path.push(y)
  await send('touchStart', direction === 'back' ? top : bottom)
  for (const y of direction === 'back' ? path : path.reverse()) await send('touchMove', y)
  await send('touchEnd')
}

export async function swipeBackUntil(phone: Phone, early: number): Promise<void> {
  for (let swipes = 0; swipes < 150; swipes += 1) {
    if ((await numbers(phone.page)).some((n) => n <= early)) return
    await swipe(phone, 'back')
  }
  throw new Error(`swiping back never showed a number up to ${early}`)
}

export async function swipeBack(phone: Phone): Promise<void> {
  await swipe(phone, 'back')
}

/** The index of the screen row whose text ends with the given text, or -1. */
export async function rowEndingWith(page: Page, ending: string): Promise<number> {
  const rows = await page.locator('.xterm-rows > div').allInnerTexts()
  return rows.findIndex((row) => row.replace(/ /g, ' ').trimEnd().endsWith(ending))
}

/** A finger tap in the middle of one screen row. */
export async function tapRow(phone: Phone, row: number): Promise<void> {
  const box = await phone.page.locator('.xterm-rows > div').nth(row).boundingBox()
  assert.ok(box, `row ${row} has no box`)
  await phone.page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
}

export async function swipeForward(phone: Phone): Promise<void> {
  await swipe(phone, 'forward')
}

export async function tapTerminal(phone: Phone): Promise<void> {
  const box = await phone.page.locator('.term').boundingBox()
  assert.ok(box)
  await phone.page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  const focused = await phone.page.evaluate(() => document.activeElement?.className)
  assert.match(String(focused), /xterm-helper-textarea/, 'a tap did not focus the keyboard')
}
