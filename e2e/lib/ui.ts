import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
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
    const skip = '.xterm, .visually-hidden, [hidden], .desk-view'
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

async function layout(phone: Phone, name: string): Promise<void> {
  const { page } = phone
  const checks: [number, string | undefined][] = [
    [390, undefined],
    [320, undefined],
  ]
  if (name.startsWith('clipboard') || name.startsWith('screen') || name.startsWith('path-badge'))
    checks.push([320, '24px'])
  for (const [width, size] of checks) {
    await page.setViewportSize({ width, height: 844 })
    if (size)
      await page.evaluate((px) => document.documentElement.style.setProperty('font-size', px), size)
    await sleep(150)
    const found = await problems(page)
    if (size) await page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
    assert.deepEqual(found, [], `${name} at ${width} px${size ? ` with ${size} text` : ''}`)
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
    name.startsWith('screen') ||
    name.startsWith('devices') ||
    name.startsWith('path-badge') ||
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
  await page
    .getByRole('status')
    .filter({ hasText: `Connected to ${host}` })
    .waitFor({ timeout: ms })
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
