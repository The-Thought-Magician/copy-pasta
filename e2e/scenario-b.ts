import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { noBrowserErrors } from './lib/checks.ts'
import { startBAgent } from './lib/link.ts'
import { type Chrome, openPhone, type Phone } from './lib/phone.ts'
import { stop } from './lib/procs.ts'
import { startStack } from './lib/stack.ts'
import { connected, diagnose, heading, seen, shot, startPairing } from './lib/ui.ts'
import { sleep, step, until } from './lib/util.ts'

const MB = 1024 * 1024
const SYSTEM32 = '/mnt/c/Windows/System32'
const POWERSHELL = `${SYSTEM32}/WindowsPowerShell/v1.0/powershell.exe`
const UNICODE = 'Grüße, 世界! Ünïcödé ✓ 🎉\nsecond line\ttab'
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
  const agent = await startBAgent(stack, downloads)
  const ask = agent.ask
  let phone: Phone | undefined
  try {
    phone = await openPhone(chrome, stack.web.origin)
    const { page } = phone
    await page.getByRole('button', { name: 'Continue in the browser' }).click()
    await ask('pair')
    const offer = await agent.event('offer')
    await startPairing(page, String(offer.code))
    await agent.event('confirm')
    await heading(page, 'Locked')
    await page.getByRole('button', { name: 'Unlock' }).click()
    await connected(page, hostname())
    step('paired and unlocked against the real agent modules')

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
    await page.getByRole('button', { name: 'Show' }).click()
    assert.equal(await shown(), PASSWORD)
    step('clipboard from the laptop: Unicode text and a masked password')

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

    await page.getByRole('tab', { name: 'Power' }).click()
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
      const button = page.getByRole('button', { name: label, exact: true })
      await until(`${label} enabled`, 10_000, () => button.isEnabled())
      await button.click()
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

    await page.getByRole('button', { name: 'Shut down', exact: true }).click()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Restart', exact: true }).click()
    await page.keyboard.press('Escape')
    await sleep(2000)
    assert.equal((await recorded()).length, 5, 'a cancelled dialog sent a command')
    step('cancelling a power dialog sends nothing')

    await seen(page, 'The laptop screen is locked.')
    noBrowserErrors(phone)
  } catch (error) {
    await diagnose(phone, 'b')
    console.error(`agent output:\n${agent.proc.output()}`)
    throw error
  } finally {
    await phone?.close().catch(() => undefined)
    await stop(agent.proc)
    await stack.stop()
  }
}
