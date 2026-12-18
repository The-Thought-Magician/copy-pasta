import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { copypasta } from './lib/agent.ts'
import type { Phone } from './lib/phone.ts'
import { launch, runToEnd } from './lib/procs.ts'
import {
  decryptPush,
  type FakePushService,
  makeSubscription,
  startPushService,
} from './lib/push.ts'
import { repo, type Stack } from './lib/stack.ts'
import { connected, heading, shot } from './lib/ui.ts'
import { step, until } from './lib/util.ts'

const MAIN = join(repo, 'apps', 'agent', 'src', 'main.ts')

type Payload = Record<string, unknown>

// Headless Chrome cannot get a push subscription from a real push service. The page gets a PushManager that
// answers with the endpoint of the fake service and the keys of the test, and says which key it was asked to use.
function fakePushManager(sub: { endpoint: string; p256dh: string; auth: string }) {
  const bytes = (text: string) =>
    Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
  const w = window as unknown as Record<string, unknown>
  w.__push = { asked: [] as string[], unsubscribed: 0, scopes: [] as string[] }
  const state = w.__push as { asked: string[]; unsubscribed: number; scopes: string[] }
  let current: unknown = null
  const made = () => ({
    endpoint: sub.endpoint,
    getKey: (name: string) => bytes(name === 'auth' ? sub.auth : sub.p256dh).buffer,
    unsubscribe: async () => {
      state.unsubscribed += 1
      current = null
      return true
    },
  })
  const registration = {
    active: { state: 'activated', addEventListener: () => {} },
    waiting: null,
    installing: null,
    pushManager: {
      getSubscription: async () => current,
      subscribe: async (options: { applicationServerKey: Uint8Array }) => {
        state.asked.push(
          btoa(String.fromCharCode(...new Uint8Array(options.applicationServerKey)))
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, ''),
        )
        current = made()
        return current
      },
    },
  }
  // Each laptop has its own scope, so its subscription is its own.
  Object.defineProperty(navigator.serviceWorker, 'register', {
    value: async (_url: string, options: { scope: string }) => {
      state.scopes.push(options.scope)
      return registration
    },
    configurable: true,
  })
  Object.defineProperty(window, 'Notification', {
    value: { permission: 'granted', requestPermission: async () => 'granted' },
    configurable: true,
  })
  if (!('PushManager' in window)) Object.defineProperty(window, 'PushManager', { value: class {} })
}

export async function notifyChecks(phone: Phone, stack: Stack): Promise<void> {
  const { page } = phone
  const service: FakePushService = await startPushService()
  const subscription = makeSubscription()
  const config = join(stack.home, '.config', 'copy-pasta')
  const env = (pane: string | undefined) => ({
    ...stack.env,
    ...(pane ? { TMUX: `${stack.tmux}/copypasta,1,0`, TMUX_PANE: pane } : {}),
  })
  const tmux = (args: string[]) =>
    execFileSync('tmux', ['-L', 'copypasta', ...args], { env: stack.env, encoding: 'utf8' }).trim()
  // tmux lists the sessions in no fixed order, so take the zsh one; its number in the list is 1 or 2.
  const zsh = tmux(['list-sessions', '-F', '#{session_name} #{@cp_shell}'])
    .split('\n')
    .find((line) => line.endsWith(' zsh'))
  const first = zsh?.split(' ')[0] ?? ''
  assert.match(first, /^[\w-]{22}$/)
  const pane = tmux(['display-message', '-p', '-t', `=${first}:`, '#{pane_id}'])
  assert.match(pane, /^%\d+$/)
  const received = () => service.received.length
  const lastPayload = (): Payload =>
    decryptPush(service.received.at(-1)?.body as Buffer, subscription) as Payload
  const subs = () =>
    existsSync(join(config, 'push.json')) ? readFileSync(join(config, 'push.json'), 'utf8') : ''
  const notify = (kind: string, withPane = true) =>
    runToEnd('node', [MAIN, 'notify', kind, ...(withPane ? ['--terminal', pane] : [])], {
      env: env(withPane ? pane : undefined),
    })

  try {
    // What the hooks print and how the CLI fails with nobody to tell.
    const printed = await copypasta(stack, ['hooks', 'print'])
    assert.equal(printed.code, 0)
    const hooks = (JSON.parse(printed.out) as { hooks: Record<string, unknown> }).hooks
    assert.deepEqual(Object.keys(hooks), ['Notification', 'Stop', 'PermissionRequest'])
    assert.equal((await notify('done')).out.trim(), 'sent to 0 devices')
    assert.equal(received(), 0)
    step('hooks print gives the settings.json hooks, and notify with no device on sends nothing')

    // The phone turns notifications on with the key the laptop gave it.
    await page.addInitScript(fakePushManager, {
      endpoint: `${service.origin}/push/phone-1`,
      p256dh: subscription.p256dh,
      auth: subscription.authKey,
    })
    await page.reload()
    await connected(page, hostname())
    await page.getByRole('tab', { name: 'More' }).click()
    await page.getByRole('heading', { name: 'Notifications' }).waitFor({ timeout: 15_000 })
    const toggle = page.getByRole('button', { name: /^Turn notifications/ })
    await until('the laptop key', 15_000, async () => await toggle.isEnabled())
    await toggle.click()
    await page.getByRole('button', { name: 'Turn notifications off' }).waitFor({ timeout: 15_000 })
    const asked = await page.evaluate(
      () => (window as unknown as { __push: { asked: string[] } }).__push.asked,
    )
    const scopes = await page.evaluate(
      () => (window as unknown as { __push: { scopes: string[] } }).__push.scopes,
    )
    assert.ok(scopes.length > 0 && scopes.every((scope) => /^\/l\/[0-9a-f]{8}\/$/.test(scope)))
    assert.equal(asked.length, 1)
    assert.equal(Buffer.from(asked[0] ?? '', 'base64url').length, 65)
    assert.equal(statSync(join(config, 'push.json')).mode & 0o777, 0o600)
    assert.equal(statSync(join(config, 'vapid.json')).mode & 0o777, 0o600)
    assert.ok(subs().includes(`${service.origin}/push/phone-1`))
    await shot(phone, 'more-notifications', 'h2:has-text("Notifications")')
    step(
      'More: notifications on (fake PushManager) subscribes with the laptop key; the laptop keeps it with mode 0600',
    )

    // copypasta notify reaches the fake push service, with fixed fields only.
    assert.equal((await notify('done')).out.trim(), 'sent to 1 device')
    assert.equal(received(), 1)
    const sent = service.received[0]
    assert.equal(sent?.path, '/push/phone-1')
    assert.match(sent?.headers.authorization ?? '', /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/)
    assert.equal(sent?.headers['content-encoding'], 'aes128gcm')
    assert.equal(
      (sent?.headers.authorization ?? '').split('k=')[1],
      asked[0],
      'the push is signed with the key the phone subscribed with',
    )
    const label = String(lastPayload().label)
    assert.match(label, /^zsh [12]$/)
    const laptop = String(lastPayload().laptop)
    assert.match(laptop, /^[0-9a-f]{8}$/)
    assert.deepEqual(lastPayload(), {
      k: 'done',
      host: hostname(),
      laptop,
      term: first,
      label,
      quiet: false,
    })
    await notify('command', false)
    assert.deepEqual(lastPayload(), {
      k: 'command',
      host: hostname(),
      laptop,
      term: null,
      label: null,
      quiet: false,
    })
    step(
      'copypasta notify done --terminal %pane reaches the push service as fixed fields: kind, laptop, terminal',
    )

    // A pane of somebody else's tmux is not a copy-pasta terminal.
    const foreign = await runToEnd('node', [MAIN, 'notify', 'needs', '--terminal', pane], {
      env: { ...stack.env, TMUX: '/tmp/tmux-1/default,1,0', TMUX_PANE: pane },
    })
    assert.equal(foreign.code, 0)
    assert.equal(lastPayload().term, null)
    step('a pane of another tmux server names no terminal')

    // Quiet and off, per kind.
    const finished = page.getByLabel('Claude Code finished')
    await finished.selectOption('off')
    await until('the choice saved', 5_000, async () => subs().includes('"done":"off"'))
    const before = received()
    assert.equal((await notify('done')).out.trim(), 'sent to 0 devices')
    assert.equal(received(), before)
    await finished.selectOption('quiet')
    await until('the choice saved', 5_000, async () => subs().includes('"done":"quiet"'))
    await notify('done')
    assert.equal(lastPayload().quiet, true)
    await finished.selectOption('loud')
    await until('the choice saved', 5_000, async () => subs().includes('"done":"loud"'))
    step('per-kind choices: off sends nothing, quiet sends a silent one')

    // Approve and Deny.
    const heard = (n: number) => until('a push', 15_000, () => received() > n)
    const ask = async (extra: string[] = [], command = 'echo secret-command-text') => {
      const before = received()
      const proc = launch('node', [MAIN, 'ask', '--terminal', pane, ...extra], { env: env(pane) })
      proc.child.stdin?.end(JSON.stringify({ tool_name: 'Bash', tool_input: { command } }))
      await heard(before)
      return proc
    }
    const long = `echo secret-command-text\n${'a long line of the request that wraps around the card\n'.repeat(40)}`
    let proc = await ask(['--wait', '60'], long)
    let payload = lastPayload()
    assert.equal(payload.k, 'needs')
    assert.equal(payload.tool, 'Bash')
    assert.equal(payload.label, label)
    assert.match(String(payload.ask), /^[\w-]{22}$/)
    assert.doesNotMatch(JSON.stringify(payload), /secret-command-text/)
    const card = page.getByRole('dialog')
    await card.waitFor({ timeout: 15_000 })
    assert.match(await card.innerText(), new RegExp(`Claude Code wants to use Bash in ${label}`))
    assert.match(await card.innerText(), /echo secret-command-text/)
    assert.match(await card.innerText(), /Approve asks for your passkey/)
    assert.equal(
      await card.evaluate((node) => node.contains(document.activeElement)),
      true,
      'the focus is not in the sheet',
    )
    assert.match(await page.locator('.waiting-banner').innerText(), /Claude needs you in/)
    for (const [width, height] of [
      [390, 844],
      [320, 844],
      [320, 568],
    ] as const) {
      await page.setViewportSize({ width, height })
      for (const name of ['Approve', 'Deny', 'Later']) {
        const box = await card.getByRole('button', { name }).boundingBox()
        assert.ok(
          box &&
            box.x >= 0 &&
            box.y >= 0 &&
            box.x + box.width <= width &&
            box.y + box.height <= height,
          `${name} is not inside the ${width}x${height} viewport`,
        )
      }
      const first = await card.locator('.approve-first').boundingBox()
      assert.ok(
        first && first.height <= height * 0.5 + 1,
        'the request is taller than half the screen',
      )
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await card.getByRole('button', { name: 'Show all' }).click()
    await shot(phone, 'ask-prompt')
    await card.getByRole('button', { name: 'Approve' }).click()
    assert.equal(await proc.exited, 0)
    let decision = JSON.parse(proc.output()) as {
      hookSpecificOutput: { decision: { behavior: string } }
    }
    assert.equal(decision.hookSpecificOutput.decision.behavior, 'allow')
    await page.getByRole('status').filter({ hasText: 'Approved.' }).waitFor({ timeout: 10_000 })
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    step('approve: the hook prints the allow decision after a fresh passkey check on the phone')

    proc = await ask(['--wait', '60'])
    await card.waitFor({ timeout: 15_000 })
    await card.getByRole('button', { name: 'Deny' }).click()
    assert.equal(await proc.exited, 0)
    decision = JSON.parse(proc.output())
    assert.equal(decision.hookSpecificOutput.decision.behavior, 'deny')
    await page.getByRole('button', { name: 'Close', exact: true }).click()
    step('deny: the hook prints the deny decision')

    // The tap on Approve in the notification: the app opens, unlocks with the passkey, then asks for a fresh one for this Approve.
    proc = await ask(['--wait', '60'])
    payload = lastPayload()
    await card.getByRole('button', { name: 'Later' }).click()
    await page.getByRole('button', { name: 'Lock', exact: true }).click()
    await heading(page, 'Locked')
    await page.goto(`${new URL(page.url()).origin}/?ask=${payload.ask}&answer=allow`)
    await heading(page, 'Locked')
    await new Promise((resolve) => setTimeout(resolve, 1500))
    assert.equal(proc.child.exitCode, null, 'the push action alone answered')
    assert.equal(page.url().includes('ask='), false, 'the request stays in the address')
    await page.getByRole('button', { name: 'Unlock' }).click()
    await connected(page, hostname())
    await card.waitFor({ timeout: 15_000 })
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      'Approve',
      'Approve is not focused',
    )
    await new Promise((resolve) => setTimeout(resolve, 1500))
    assert.equal(proc.child.exitCode, null, 'the app approved before the owner tapped')
    await card.getByRole('button', { name: 'Approve' }).click()
    assert.equal(await proc.exited, 0)
    decision = JSON.parse(proc.output())
    assert.equal(decision.hookSpecificOutput.decision.behavior, 'allow')
    step(
      'a tap on Approve opens the locked app; after the unlock the dialog waits with Approve focused, and the passkey check starts only when Approve is tapped',
    )

    // Nobody answers: no decision, so Claude Code asks on the laptop.
    proc = await ask(['--wait', '1'])
    assert.equal(await proc.exited, 0)
    assert.equal(proc.output().trim(), '')
    step('nobody answers: the hook prints nothing and exits 0')

    // Default rules and session rules, from the Approvals page.
    await page.getByRole('tab', { name: /More/ }).click()
    await page.getByRole('button', { name: /^Approvals/ }).click()
    await page.getByRole('button', { name: 'Add a rule' }).click()
    await page.getByRole('textbox').fill('Bash: echo rule-ok')
    await page.getByRole('button', { name: 'Save with passkey' }).click()
    const defaults = page.getByRole('region', { name: 'Default rules' })
    await defaults.getByText('Bash: echo rule-ok').waitFor({ timeout: 15_000 })
    await shot(phone, 'approvals-page')
    const hook = (command: string) => {
      const run = launch('node', [MAIN, 'ask', '--terminal', pane, '--wait', '3'], {
        env: env(pane),
      })
      run.child.stdin?.end(JSON.stringify({ tool_name: 'Bash', tool_input: { command } }))
      return run
    }
    const covered = hook('echo rule-ok now')
    assert.equal(await covered.exited, 0)
    assert.equal(
      (JSON.parse(covered.output()) as { hookSpecificOutput: { decision: { behavior: string } } })
        .hookSpecificOutput.decision.behavior,
      'allow',
    )
    const chained = hook('echo rule-ok; echo other')
    assert.equal(await chained.exited, 0)
    assert.equal(chained.output().trim(), '', 'a chained command was allowed by the rule')
    step('a default rule allows a matching hook at once; a chained command still waits')

    proc = await ask(['--wait', '60'])
    await page.getByRole('dialog').waitFor({ timeout: 15_000 })
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /until it ends/ })
      .click()
    assert.equal(await proc.exited, 0)
    const again = hook('echo anything')
    assert.equal(await again.exited, 0)
    assert.match(again.output(), /"behavior":"allow"/)
    await page.getByRole('tab', { name: /More/ }).click()
    // The Approvals page opened earlier is still the page open in More.
    await page.getByRole('button', { name: '‹ More' }).click()
    await page.getByRole('button', { name: /^Approvals/ }).click()
    await page.getByRole('button', { name: 'Revoke' }).click()
    await page.getByRole('button', { name: 'Revoke' }).waitFor({ state: 'detached' })
    const revoked = hook('echo anything')
    assert.equal(await revoked.exited, 0)
    assert.equal(revoked.output().trim(), '', 'the session rule still allowed after Revoke')
    await page.getByRole('button', { name: '‹ More' }).click()
    step('a session rule allows the tool in that terminal until Revoke')

    const log = (await copypasta(stack, ['activity'])).out
    assert.match(log, new RegExp(`approval \\(approved ${label}\\)`))
    assert.match(log, new RegExp(`approval \\(denied ${label}\\)`))
    assert.match(log, /notification \(on\)/)
    assert.doesNotMatch(log, /notification \(done\)/)
    assert.doesNotMatch(log, /secret-command-text/)
    step('the activity log says approved and denied with the terminal, never the command')

    // The service worker shows what a push says, as fixed text.
    await phone.context.grantPermissions(['notifications'], { origin: new URL(page.url()).origin })
    const registrations: { registrationId: string }[] = []
    phone.cdp.on('ServiceWorker.workerRegistrationUpdated', (event) =>
      registrations.push(...event.registrations),
    )
    await phone.cdp.send('ServiceWorker.enable')
    await until('a registration', 5_000, () => registrations.length > 0)
    const shown = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration()
      return registration ? registration.scope : ''
    })
    assert.ok(shown.startsWith('http'))
    await phone.cdp.send('ServiceWorker.deliverPushMessage', {
      origin: new URL(page.url()).origin,
      registrationId: registrations[0]?.registrationId ?? '',
      data: JSON.stringify({
        k: 'needs',
        host: 'LAPTOP-EXAMPLE',
        term: first,
        label: 'zsh 2',
        tool: 'Bash',
        ask: first,
        quiet: false,
      }),
    })
    const notices = await until('the notification', 10_000, async () => {
      const list = await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration()
        const all = (await registration?.getNotifications()) ?? []
        return all.map((n) => ({
          title: n.title,
          body: n.body,
          actions: (n as unknown as { actions: { action: string }[] }).actions.map((a) => a.action),
        }))
      })
      return list.length > 0 && list
    })
    assert.deepEqual(notices[0], {
      title: 'Claude Code needs you on LAPTOP-EXAMPLE',
      body: 'Wants to use Bash · zsh 2',
      actions: ['allow', 'deny'],
    })
    step('the service worker shows the fixed title, the tool name and Approve and Deny')

    // A push service that no longer knows the subscription: the laptop drops it.
    service.status = 410
    assert.equal((await notify('done')).out.trim(), 'sent to 0 devices')
    await until('the subscription dropped', 5_000, async () => !subs().includes('phone-1'))
    step('a 410 from the push service drops the subscription')

    // Turning it off from More, with the app showing what the laptop now says.
    service.status = 201
    await page.reload()
    await connected(page, hostname())
    await page.getByRole('tab', { name: 'More' }).click()
    await page.getByRole('button', { name: 'Turn notifications on' }).waitFor({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Turn notifications on' }).click()
    await page.getByRole('button', { name: 'Turn notifications off' }).waitFor({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Turn notifications off' }).click()
    await page.getByRole('button', { name: 'Turn notifications on' }).waitFor({ timeout: 15_000 })
    await until('the subscription removed', 5_000, async () => !subs().includes('phone-1'))
    const unsubscribed = await page.evaluate(
      () => (window as unknown as { __push: { unsubscribed: number } }).__push.unsubscribed,
    )
    assert.ok(unsubscribed >= 1)
    const quiet = received()
    assert.equal((await notify('done')).out.trim(), 'sent to 0 devices')
    assert.equal(received(), quiet)
    step('turning notifications off removes the subscription on the phone and on the laptop')
  } finally {
    await service.close()
  }
}
