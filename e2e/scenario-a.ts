import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { copypasta, host, startAgent, startPair } from './lib/agent.ts'
import { browserHealth, laptopShows, noBrowserErrors, tmuxText } from './lib/checks.ts'
import { type Chrome, openPhone, type Phone } from './lib/phone.ts'
import { type Proc, stop } from './lib/procs.ts'
import { startStack } from './lib/stack.ts'
import {
  cancelComposition,
  commitComposition,
  compose,
  connected,
  diagnose,
  heading,
  lineAppears,
  numbers,
  phoneCheckCode,
  rowEndingWith,
  screenLines,
  seen,
  shot,
  startPairing,
  swipeBack,
  swipeBackUntil,
  swipeForward,
  tapRow,
  tapTerminal,
  terminalLooksRight,
  typeLine,
} from './lib/ui.ts'
import { sleep, step, until } from './lib/util.ts'
import { notifyChecks } from './notify.ts'

function tamper(code: string): string {
  const offer = JSON.parse(Buffer.from(code, 'base64url').toString('utf8')) as { secret: string }
  offer.secret = randomBytes(32).toString('base64url')
  return Buffer.from(JSON.stringify(offer)).toString('base64url')
}

export async function scenarioA(chrome: Chrome): Promise<void> {
  const stack = await startStack('a')
  let agent: Proc | undefined
  let opened: Phone | undefined
  try {
    agent = await startAgent(stack)
    const phone = await openPhone(chrome, stack.web.origin)
    opened = phone
    const { page } = phone
    await heading(page, 'Add copy-pasta to your home screen')
    await shot(phone, 'install')
    await browserHealth(phone)
    await page.getByRole('button', { name: 'Continue in the browser' }).click()
    await heading(page, 'Pair with your laptop')
    await shot(phone, 'pair')

    await startPairing(page, 'this is not a pairing code')
    await seen(page, /That code is not valid/)
    step('a malformed pairing code is rejected on the phone')
    await page.getByRole('button', { name: 'Try again' }).click()

    const forged = await startPair(stack)
    await startPairing(page, tamper(forged.code))
    await heading(page, 'Pairing did not finish', 45_000)
    step(`a code with the wrong secret does not pair: ${await page.getByRole('alert').innerText()}`)
    await forged.cancel()
    await page.getByRole('button', { name: 'Try again' }).click()

    const refused = await startPair(stack)
    await startPairing(page, refused.code)
    const shown = await phoneCheckCode(page)
    assert.equal(await refused.prompt(), shown, 'phone and laptop show different check codes')
    await shot(phone, 'pairing-check-code')
    await refused.answer(false)
    await seen(page, /The laptop refused this phone/)
    step('a refused pairing ends with the refusal message')
    await page.getByRole('button', { name: 'Try again' }).click()

    const pair = await startPair(stack)
    await startPairing(page, pair.code)
    const phoneCode = await phoneCheckCode(page)
    assert.equal(await pair.prompt(), phoneCode, 'phone and laptop show different check codes')
    step(`phone and laptop show the same check code ${phoneCode}`)
    const approved = await pair.answer(true)
    assert.match(approved.out, /paired Phone \(/)
    await heading(page, 'Locked')
    await shot(phone, 'locked')
    step('approved pairing: the app shows Locked')

    await page.getByRole('button', { name: 'Unlock' }).click()
    await connected(page, host)
    const unlocks = () => (agent?.output().match(/unlock\.ok/g) ?? []).length
    assert.equal(unlocks(), 1)
    await shot(phone, 'clipboard')
    await page.getByRole('tab', { name: 'Files' }).click()
    await shot(phone, 'files')
    await page.getByRole('tab', { name: 'More' }).click()
    await shot(phone, 'more')
    await page.getByRole('tab', { name: 'Terminal' }).click()
    await shot(phone, 'terminals-none')
    step('unlocked with the passkey')

    await page.getByRole('button', { name: 'New zsh' }).click()
    await until('the zsh prompt', 30_000, async () =>
      /\w%/.test(await page.locator('.xterm-rows').innerText()),
    )
    await typeLine(page, 'echo $((6*7))')
    await lineAppears(page, '42')
    await laptopShows(stack, '42')
    await shot(phone, 'terminal-zsh')
    step('zsh prints 42 on the phone and on the laptop')
    await terminalLooksRight(page)
    step('the terminal is styled: no helper box, no measuring row, first row on top')

    // The on-screen keyboard (a short viewport with the terminal focused) takes the tab bar's room for the terminal.
    await page.locator('.xterm-helper-textarea').focus()
    await page.setViewportSize({ width: 390, height: 400 })
    await until('the tab bar to hide for the keyboard', 5_000, async () => {
      return (await page.locator('.tabbar').count()) === 0
    })
    await until('the terminal to fit the short screen', 5_000, async () => {
      const term = await page.locator('.term').boundingBox()
      return term !== null && term.y + term.height <= 400
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await until('the tab bar to come back', 5_000, async () => {
      return (await page.locator('.tabbar').count()) === 1
    })
    const termBox = await page.locator('.term').boundingBox()
    const barBox = await page.locator('.tabbar').boundingBox()
    assert.ok(
      termBox && barBox && termBox.y + termBox.height <= barBox.y,
      'the terminal reaches under the tab bar',
    )
    step(
      'the keyboard hides the tab bar and the terminal fits; the bar returns with the full screen',
    )

    // A line of 309 characters, longer than the screen is wide, that the shell prints as one line.
    const long = `long-${'0'.repeat(299)}7-fin`
    await typeLine(page, "echo long-$(printf '%0300d' 7)-$(echo fin)")
    await until(
      'the long line on screen',
      15_000,
      async () => (await rowEndingWith(page, '-fin')) >= 0,
    )
    await phone.context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const readClipboard = () => page.evaluate(() => navigator.clipboard.readText())

    await typeLine(page, 'seq 1 60')
    await lineAppears(page, '60')
    for (let swipes = 0; (await rowEndingWith(page, '-fin')) < 0; swipes += 1) {
      assert.ok(swipes < 40, 'swiping back never showed the end of the long line')
      await swipeBack(phone)
    }
    assert.match(
      await page.locator('.xterm-rows').innerText(),
      /\[\d+\/\d+\]/,
      'the screen shows no tmux position marker, so the scroll test proves nothing',
    )

    await page.getByRole('button', { name: 'Select' }).click()
    await seen(page, 'Tap a line to copy it, or drag over text to select it, then tap Copy.')
    // The row before the end holds only zeros: a middle row of the wrapped line, not its first or last.
    await tapRow(phone, (await rowEndingWith(page, '-fin')) - 1)
    await seen(page, `Copied ${long.length} characters.`)
    assert.equal(await readClipboard(), long, 'a tap did not copy the whole line')
    step('Select mode: a tap on one row of a long line copies the whole line, even scrolled back')

    await page.getByRole('button', { name: 'Text', exact: true }).click()
    const textBox = page.locator('.term-text')
    await textBox.waitFor({ timeout: 15_000 })
    const text = (await textBox.textContent()) ?? ''
    assert.ok(text.split('\n').includes(long), 'the long line is not whole in the text view')
    assert.ok(text.split('\n').includes('60'), 'the newest line is missing from the text view')
    assert.doesNotMatch(text, /\[\d+\/\d+\]/, 'the tmux position marker is in the text view')
    assert.equal(
      await page
        .locator('.term-text')
        .evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop <= 2),
      true,
    )
    await shot(phone, 'terminal-text')
    await page.getByRole('button', { name: 'Copy all' }).click()
    await seen(page, `Copied ${text.length} characters.`)
    assert.equal(await readClipboard(), text, 'Copy all did not copy what is textBox')
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    assert.equal(await textBox.count(), 0, 'the text stays after Back')
    step('Text: the long line is whole, no tmux marker, scrolled to the end; Copy all copies it')

    await typeLine(page, 'seq 1 2000')
    await lineAppears(page, '2000')
    await swipeBackUntil(phone, 200)
    await typeLine(page, 'echo live-ok')
    await lineAppears(page, 'live-ok')
    await laptopShows(stack, 'live-ok')
    assert.ok(
      (await numbers(page)).some((n) => n > 1900),
      'typing did not return to the live prompt',
    )
    step(
      '2000 lines in one burst: a swipe reaches an early number, typing returns to the live prompt',
    )

    await tapTerminal(phone)
    await typeLine(page, 'echo tap-ok')
    await laptopShows(stack, 'tap-ok')
    assert.doesNotMatch(
      tmuxText(stack),
      /\[<\d+;\d+;\d+[Mm]/,
      'a tap put a mouse report in the shell',
    )
    step('a tap focuses the keyboard and sends no mouse click to the shell')

    const keys = page.getByRole('toolbar', { name: 'Terminal keys' })
    await page.keyboard.type('echo enter-ok')
    await keys.getByRole('button', { name: 'Enter' }).tap()
    await lineAppears(page, 'enter-ok')
    await laptopShows(stack, 'enter-ok')
    step('the Enter key runs a typed command and its output reaches the laptop')

    await typeLine(page, 'cat')
    await keys.getByRole('button', { name: 'Ctrl' }).tap()
    await keys.getByRole('button', { name: 'Ctrl+D' }).tap()
    await typeLine(page, 'echo cat-done')
    await lineAppears(page, 'cat-done')
    step('tapping Ctrl then D by touch ends cat')

    await typeLine(page, 'sleep 100')
    await keys.getByRole('button', { name: 'Ctrl' }).tap()
    await keys.getByRole('button', { name: 'Ctrl+C' }).tap()
    await typeLine(page, 'echo sleep-done')
    await lineAppears(page, 'sleep-done')
    step('tapping Ctrl then C by touch stops sleep')

    await typeLine(page, 'echo d-start; cat')
    await lineAppears(page, 'd-start')
    await keys.getByRole('button', { name: 'Ctrl' }).tap()
    await compose(phone, 'd')
    await until('the prompt back after a composed d with Ctrl on', 10_000, async () => {
      const lines = await screenLines(page)
      return (lines[lines.lastIndexOf('d-start') + 1] ?? '').endsWith('%')
    })
    await cancelComposition(phone)
    await sleep(500)
    await typeLine(page, 'echo d-clean')
    await lineAppears(page, 'd-clean')
    step('Ctrl then a composed d ends cat at once, and no stray d reaches the shell')

    await typeLine(page, 'cat')
    await compose(phone, 'hello')
    await commitComposition(phone, 'hello ')
    await page.keyboard.press('Enter')
    await until('the word twice, typed and echoed by cat', 10_000, async () =>
      (await screenLines(page)).some((line) => line === 'hello'),
    )
    await sleep(500)
    const hellos = (await screenLines(page)).filter((line) => line.includes('hello'))
    assert.deepEqual(hellos, ['hello', 'hello'], 'a committed word did not arrive exactly once')
    await keys.getByRole('button', { name: 'Ctrl' }).tap()
    await keys.getByRole('button', { name: 'Ctrl+D' }).tap()
    await typeLine(page, 'echo hello-done')
    await lineAppears(page, 'hello-done')
    step('a composed and committed word arrives once')

    await typeLine(page, 'cat')
    await compose(phone, 'copy')
    await keys.getByRole('button', { name: 'Tab' }).tap()
    await compose(phone, 'copy')
    await page.keyboard.press('Enter')
    await until('the word echoed after Tab', 10_000, async () =>
      (await screenLines(page)).some((line) => line === 'copy'),
    )
    await sleep(500)
    const copies = (await screenLines(page)).filter((line) => line.includes('copy'))
    assert.deepEqual(copies, ['copy', 'copy'], 'the word sent before Tab came back and doubled')
    assert.equal(
      (await page.locator('.xterm-helper-textarea').inputValue()).trim(),
      '',
      'the field still holds a sent word',
    )
    await keys.getByRole('button', { name: 'Ctrl' }).tap()
    await keys.getByRole('button', { name: 'Ctrl+D' }).tap()
    await typeLine(page, 'echo copy-done')
    await lineAppears(page, 'copy-done')
    step('a word sent by Tab is not sent again when the keyboard offers it again')

    await compose(phone, 'echo enter-word')
    await keys.getByRole('button', { name: 'Enter' }).tap()
    await lineAppears(page, 'enter-word')
    await sleep(500)
    const entered = (await screenLines(page)).filter((line) => line.includes('enter-word'))
    assert.equal(entered.filter((line) => line === 'enter-word').length, 1)
    assert.ok(
      entered.every((line) => line.split('enter-word').length <= 2),
      'the word doubled',
    )
    step('an uncommitted word is sent once, then the Enter key runs it')

    await compose(phone, 'echo par')
    await keys.getByRole('button', { name: 'Ctrl' }).tap()
    await keys.getByRole('button', { name: 'Ctrl+C' }).tap()
    await sleep(500)
    const partial = (await screenLines(page)).filter((line) => line.includes('echo par'))
    assert.equal(partial.length, 1, `the pending word was sent ${partial.length} times`)
    assert.ok(
      partial.every((line) => line.split('echo par').length === 2),
      'the word doubled',
    )
    await typeLine(page, 'echo par-done')
    await lineAppears(page, 'par-done')
    step('a word in progress goes out once before Ctrl and the C button')

    await typeLine(page, 'zsh -f')
    await typeLine(page, "PS1='inner> '")
    await typeLine(page, 'cat')
    await keys.getByRole('button', { name: 'Ctrl' }).tap()
    await keys.getByRole('button', { name: 'Ctrl+D' }).tap()
    await keys.getByRole('button', { name: 'Ctrl+D' }).tap()
    await typeLine(page, 'echo twice-done')
    await lineAppears(page, 'twice-done')
    const asked = (await screenLines(page)).filter((line) => line.endsWith('echo twice-done'))
    assert.equal(asked.length, 1)
    assert.ok(!asked[0]?.startsWith('inner>'), 'the inner zsh is still running')
    step('Ctrl then D twice ends the inner cat and the inner zsh, with one Ctrl tap')

    await keys.getByRole('button', { name: 'Ctrl' }).tap()
    const focused = await page.evaluate(() => document.activeElement?.className)
    assert.match(
      String(focused),
      /xterm-helper-textarea/,
      'tapping Ctrl took focus from the terminal',
    )
    await shot(phone, 'terminal-ctrl')
    await page.keyboard.type('r')
    await until('zsh history search', 15_000, async () =>
      (await page.locator('.xterm-rows').innerText()).includes('bck-i-search'),
    )
    await keys.getByRole('button', { name: 'Ctrl' }).tap()
    await keys.getByRole('button', { name: 'Ctrl+C' }).tap()
    await typeLine(page, 'echo search-done')
    await lineAppears(page, 'search-done')
    step('Ctrl set by touch leaves the terminal focused, so a typed r opens history search')

    await page.getByRole('button', { name: 'Commands' }).click()
    const saved = page.locator('.saved-commands')
    await saved.getByRole('button', { name: 'Add a command' }).click()
    await saved.getByLabel('Command').fill('echo saved-$((6*7))')
    await saved.getByLabel('Press Enter after typing it').check()
    await saved.getByRole('button', { name: 'Save' }).click()
    await saved.getByRole('button', { name: 'Add a command' }).click()
    await saved.getByLabel('Command').fill('echo kept-for-later')
    await saved.getByRole('button', { name: 'Save' }).click()
    await shot(phone, 'saved-commands')
    await saved.getByRole('button', { name: 'Type echo saved-$((6*7))' }).click()
    await lineAppears(page, 'saved-42')
    await page.getByRole('button', { name: 'Commands' }).click()
    await saved.getByRole('button', { name: 'Type echo kept-for-later' }).click()
    await until('the command typed but not run', 15_000, async () =>
      (await page.locator('.xterm-rows').innerText()).includes('% echo kept-for-later'),
    )
    assert.equal(
      (await page.locator('.xterm-rows').innerText()).split('kept-for-later').length - 1,
      1,
      'a command without Enter is typed only once',
    )
    await page.locator('.xterm-helper-textarea').focus()
    await page.keyboard.press('Control+U')
    step('saved commands: one runs with Enter, one is only typed')

    await typeLine(page, 'seq 1 100 | less')
    await until('less', 15_000, async () =>
      (await screenLines(page)).some((line) => line.trim() === ':'),
    )
    assert.ok((await numbers(page)).includes(1))
    await swipeForward(phone)
    await until(
      'less scrolled by the swipe',
      10_000,
      async () => !(await numbers(page)).includes(1),
    )
    await page.keyboard.press('G')
    await until('the end of less', 15_000, async () =>
      (await screenLines(page)).some((line) => line.trim() === '(END)'),
    )
    await page.keyboard.press('q')
    await typeLine(page, 'echo $((9*9))')
    await lineAppears(page, '81')
    step('less still works, by key and by swipe')

    await page.getByRole('button', { name: 'Back' }).click()
    await page.getByRole('button', { name: 'New PowerShell' }).click()
    await until('the PowerShell prompt', 60_000, async () =>
      (await page.locator('.xterm-rows').innerText()).includes('PS '),
    )
    await typeLine(page, '6*7')
    await lineAppears(page, '42', 60_000)
    step('PowerShell prints 42')
    await typeLine(page, '1..2000')
    await lineAppears(page, '2000', 60_000)
    await swipeBackUntil(phone, 200)
    await typeLine(page, '"ps-live"')
    await lineAppears(page, 'ps-live')
    step('PowerShell: a swipe reaches an early number and typing returns to the live prompt')

    await page.getByRole('button', { name: 'Back' }).click()
    const openers = page.locator('.term-owner')
    await until('who opened each terminal', 15_000, async () => (await openers.count()) === 2)
    assert.match(await openers.nth(0).innerText(), /^zsh 1 · opened by \S/)
    assert.doesNotMatch(await openers.nth(0).innerText(), /unknown/)
    await shot(phone, 'terminals-two')
    await page.getByRole('button', { name: 'Open zsh 1' }).click()
    await swipeBackUntil(phone, 200)
    const sockets = phone.sockets.opened
    phone.outage.open = true
    await stack.web.restart()
    await until('a new socket', 40_000, () => phone.sockets.opened > sockets)
    await connected(page, host, 60_000)
    phone.outage.open = false
    assert.equal(unlocks(), 1, 'the passkey was used again after the reconnect')
    await typeLine(page, 'echo $((7*8))')
    await lineAppears(page, '56')
    await laptopShows(stack, '56')
    step(
      'after a relay restart the terminal reattaches without a new unlock, typing leaves scrollback',
    )
    await swipeBackUntil(phone, 200)
    await typeLine(page, 'echo again-ok')
    await lineAppears(page, 'again-ok')
    step('after the restart the earlier history is still reachable')

    await page.reload()
    await connected(page, host)
    assert.equal(await page.getByRole('heading', { name: 'Pair with your laptop' }).count(), 0)
    assert.equal(unlocks(), 1)
    step('a reload needs no new pairing and no new unlock')

    await notifyChecks(phone, stack)

    await page.getByRole('button', { name: 'Lock', exact: true }).click()
    await heading(page, 'Locked')
    assert.equal(await page.getByRole('tab').count(), 0, 'tabs are shown while locked')
    const status = await copypasta(stack, ['status'])
    assert.match(status.out, /unlocked: 0/)
    const push = await copypasta(stack, ['send-text'])
    assert.equal(push.code, 1)
    assert.match(push.out, /no phone is connected and unlocked/)
    const locked = await copypasta(stack, ['devices'])
    assert.match(locked.out, /locked\s+owner/)
    const deviceId = locked.out.trim().split(/\s+/)[0] ?? ''
    const log = await copypasta(stack, ['activity'])
    for (const want of [
      /connected/,
      /unlocked/,
      /opened a terminal \(zsh\)/,
      /opened a terminal \(powershell\)/,
    ]) {
      assert.match(log.out, want)
    }
    assert.doesNotMatch(log.out, /echo|ps-live|again-ok/)
    assert.equal((await copypasta(stack, ['activity', '--device', deviceId])).out, log.out)
    assert.match(
      (await copypasta(stack, ['activity', '--device', 'nobody'])).out,
      /nothing has been logged/,
    )
    assert.match((await copypasta(stack, ['owner', deviceId])).out, /is now the owner/)
    assert.equal((await copypasta(stack, ['owner', 'nobody'])).code, 1)
    await page.reload()
    await heading(page, 'Locked')
    assert.equal(await page.getByRole('tab').count(), 0)
    step('a locked phone shows nothing and the laptop cannot push to it')

    await page.getByRole('button', { name: 'Unlock' }).click()
    await connected(page, host)
    assert.equal(unlocks(), 3, 'unlock did not use the passkey')
    const listed = await copypasta(stack, ['devices'])
    const id = listed.out.trim().split(/\s+/)[0] ?? ''
    phone.outage.open = true
    const revoked = await copypasta(stack, ['revoke', id])
    assert.match(revoked.out, new RegExp(`revoked ${id}`))
    await heading(page, 'This laptop no longer accepts this phone', 90_000)
    await shot(phone, 'unpaired')
    assert.match((await copypasta(stack, ['devices'])).out, /no devices are paired/)
    step('revoke ends the session and the app says the laptop no longer accepts it')

    noBrowserErrors(phone)
    await phone.close()
  } catch (error) {
    await diagnose(opened, 'a')
    console.error(`agent output:\n${agent?.output()}`)
    throw error
  } finally {
    if (agent) await stop(agent)
    await stack.stop()
  }
}
