import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import type { Phone } from './phone.ts'
import { scratch } from './stack.ts'
import { until } from './util.ts'

const SHOTS = join(scratch, 'screens')
const WAIT = 30_000

export async function shot(phone: Phone, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true })
  for (const scheme of ['light', 'dark'] as const) {
    await phone.page.emulateMedia({ colorScheme: scheme })
    await phone.page.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) })
  }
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
