import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import type { Phone } from './phone.ts'
import type { Stack } from './stack.ts'
import { step, until } from './util.ts'

export async function browserHealth(phone: Phone): Promise<void> {
  const { page, cdp } = phone
  const worker = await page.evaluate(async () => {
    const ready = await Promise.race([
      navigator.serviceWorker.ready.then((registration) => registration.active?.state ?? 'none'),
      new Promise<string>((resolve) => setTimeout(resolve, 10_000, 'timeout')),
    ])
    return ready
  })
  assert.match(worker, /^activat(ing|ed)$/, 'service worker did not become active')
  step('service worker registered and active')

  const manifest = await cdp.send('Page.getAppManifest')
  assert.deepEqual(manifest.errors, [], 'manifest has errors')
  const parsed = JSON.parse(manifest.data ?? '{}') as { name: string; icons: { src: string }[] }
  assert.equal(parsed.name, 'copy-pasta')
  const statuses = await page.evaluate(
    (paths) => Promise.all(paths.map((path) => fetch(path).then((r) => r.status))),
    ['/manifest.webmanifest', ...parsed.icons.map((icon) => icon.src)],
  )
  assert.deepEqual(
    statuses,
    statuses.map(() => 200),
    'manifest or an icon did not load',
  )
  step('manifest and its icons load')
}

export function noBrowserErrors(phone: Phone): void {
  assert.deepEqual(
    phone.errors.map((entry) => `${entry.type}: ${entry.text}`),
    [],
    'the browser logged errors outside the planned outages',
  )
  step('no console errors, no CSP violations')
}

export function tmuxText(stack: Stack): string {
  const run = (args: string[]) =>
    execFileSync('tmux', ['-L', 'copypasta', ...args], { env: stack.env, encoding: 'utf8' })
  const sessions = run(['list-sessions', '-F', '#{session_name}']).split('\n').filter(Boolean)
  return sessions.map((id) => run(['capture-pane', '-p', '-t', `=${id}:`])).join('\n')
}

export async function laptopShows(stack: Stack, wanted: string): Promise<void> {
  await until(`laptop terminal line "${wanted}"`, 15_000, () =>
    tmuxText(stack)
      .split('\n')
      .some((line) => line.trim() === wanted),
  )
}
