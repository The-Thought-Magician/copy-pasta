import { describe, expect, it, vi } from 'vitest'
import { installNotifications } from './notify.ts'

const A = 'AAAAAAAAAAAAAAAAAAAAAA'
const B = 'BBBBBBBBBBBBBBBBBBBBBB'

type Handler = (event: never) => void

function setup(
  windows: { focus: () => Promise<unknown>; postMessage: (m: unknown) => void }[] = [],
) {
  const handlers = new Map<string, Handler>()
  const shown: { title: string; options: Record<string, unknown> }[] = []
  const opened: string[] = []
  const scope = {
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options })
      },
    },
    clients: {
      matchAll: async () => windows,
      openWindow: async (url: string) => {
        opened.push(url)
      },
    },
  }
  installNotifications(scope)
  const push = async (data: unknown, raw?: () => unknown) => {
    let pending: Promise<unknown> | undefined
    handlers.get('push')?.({
      data: data === null ? null : { json: raw ?? (() => data) },
      waitUntil: (work: Promise<unknown>) => (pending = work),
    } as never)
    await pending
  }
  const click = async (action: string, data: unknown) => {
    const close = vi.fn()
    let pending: Promise<unknown> | undefined
    handlers.get('notificationclick')?.({
      action,
      notification: { close, data },
      waitUntil: (work: Promise<unknown>) => (pending = work),
    } as never)
    await pending
    return close
  }
  return { handlers, shown, opened, push, click }
}

describe('push', () => {
  it('shows fixed text with the laptop and the terminal', async () => {
    const { shown, push } = setup()
    await push({ k: 'done', host: 'LAPTOP-EXAMPLE', term: A, label: 'zsh 2', quiet: false })
    await push({ k: 'command', host: 'LAPTOP-EXAMPLE', term: null, label: null, quiet: true })
    expect(shown[0]).toMatchObject({
      title: 'Claude Code finished on LAPTOP-EXAMPLE',
      options: { body: 'zsh 2', silent: false, tag: `done-${A}`, actions: [] },
    })
    expect(shown[1]).toMatchObject({
      title: 'A command finished on LAPTOP-EXAMPLE',
      options: { body: '', silent: true, tag: 'command-any' },
    })
  })

  it('shows Approve and Deny with the tool name and nothing else for a question', async () => {
    const { shown, push } = setup()
    await push({
      k: 'needs',
      host: 'LAPTOP-EXAMPLE',
      term: A,
      label: 'zsh 2',
      tool: 'Bash',
      ask: B,
      quiet: false,
    })
    expect(shown[0]).toMatchObject({
      title: 'Claude Code needs you on LAPTOP-EXAMPLE',
      options: {
        body: 'Wants to use Bash · zsh 2',
        tag: `ask-${B}`,
        data: { term: A, ask: B },
        actions: [
          { action: 'allow', title: 'Approve' },
          { action: 'deny', title: 'Deny' },
        ],
      },
    })
  })

  it('shows needs without a question as plain text, and never a tool name without a question', async () => {
    const { shown, push } = setup()
    await push({ k: 'needs', host: 'H', term: A, label: 'zsh 1', tool: 'Bash', quiet: false })
    expect(shown[0]?.options.body).toBe('zsh 1')
    expect(shown[0]?.options.actions).toEqual([])
  })

  it('still shows a notice for a push it cannot read', async () => {
    const { shown, push } = setup()
    await push(null)
    await push({ k: 'explode', host: 'x'.repeat(65), term: 'no', label: '', ask: 'no' })
    await push(undefined, () => {
      throw new SyntaxError('bad json')
    })
    await push('text')
    expect(shown.map((entry) => entry.title)).toEqual([
      'Message from your laptop',
      'Message from your laptop',
      'Message from your laptop',
      'Message from your laptop',
    ])
    expect(shown[1]?.options).toMatchObject({ tag: 'other-any', data: {}, silent: false })
  })
})

describe('the laptop tag', () => {
  it('is kept from the push for the tap, and a malformed one is dropped', async () => {
    const { shown, push } = setup()
    await push({ k: 'done', host: 'H', laptop: 'ab12cd34', term: A, label: 'zsh 1', quiet: false })
    await push({ k: 'done', host: 'H', laptop: 'AB12CD34', term: A, label: 'zsh 1', quiet: false })
    await push({ k: 'done', host: 'H', laptop: 5, term: A, label: 'zsh 1', quiet: false })
    expect(shown[0]?.options).toMatchObject({ data: { laptop: 'ab12cd34', term: A } })
    expect(shown[1]?.options).toMatchObject({ data: { laptop: undefined } })
    expect(shown[2]?.options).toMatchObject({ data: { laptop: undefined } })
  })

  it('goes in the address first, so the app opens that laptop', async () => {
    const { click, opened } = setup()
    await click('', { laptop: 'ab12cd34', term: A })
    await click('', { laptop: 'nope', term: A })
    await click('', { laptop: 'ab12cd34' })
    expect(opened).toEqual([`/?laptop=ab12cd34&term=${A}`, `/?term=${A}`, '/?laptop=ab12cd34'])
  })

  it('goes to an app that is already open', async () => {
    const postMessage = vi.fn()
    const { click } = setup([{ focus: async () => undefined, postMessage }])
    await click('', { laptop: 'ab12cd34', term: A })
    expect(postMessage).toHaveBeenCalledWith({
      copypasta: 'open',
      intent: { laptop: 'ab12cd34', term: A },
    })
  })
})

describe('notificationclick', () => {
  it('opens the app on the terminal when it is not open', async () => {
    const { click, opened } = setup()
    const close = await click('', { term: A })
    expect(close).toHaveBeenCalled()
    expect(opened).toEqual([`/?term=${A}`])
  })

  it('opens the app on a question with the chosen answer', async () => {
    const { click, opened } = setup()
    await click('allow', { term: A, ask: B })
    await click('deny', { ask: B })
    await click('', { ask: B })
    await click('other', { ask: B })
    expect(opened).toEqual([
      `/?term=${A}&ask=${B}&answer=allow`,
      `/?ask=${B}&answer=deny`,
      `/?ask=${B}`,
      `/?ask=${B}`,
    ])
  })

  it('opens the plain app for a notification with no data, and ignores a bad id', async () => {
    const { click, opened } = setup()
    await click('', undefined)
    await click('allow', { term: 'x', ask: 'y' })
    expect(opened).toEqual(['/', '/'])
  })

  it('tells an open app, so that it keeps its connection', async () => {
    const focus = vi.fn(async () => undefined)
    const postMessage = vi.fn()
    const { click, opened } = setup([{ focus, postMessage }])
    await click('deny', { ask: B })
    expect(focus).toHaveBeenCalled()
    expect(postMessage).toHaveBeenCalledWith({
      copypasta: 'open',
      intent: { ask: B, answer: 'deny' },
    })
    expect(opened).toEqual([])
  })
})
