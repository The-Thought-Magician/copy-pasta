import { DEFAULT_MODES, toBase64Url } from '@copy-pasta/protocol'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import type { BrowserPush } from '../net/push.ts'
import { NotifySettings } from './NotifySettings.tsx'

const KEY = toBase64Url(new Uint8Array(65).fill(4))
const SUB = { endpoint: 'https://push.example.com/x', p256dh: 'p', auth: 'a' }

function fakePush(options: { supported?: boolean; permission?: 'granted' | 'denied' } = {}) {
  const push: BrowserPush = {
    supported: () => options.supported ?? true,
    permission: () => 'default',
    request: vi.fn(async () => options.permission ?? 'granted'),
    subscribe: vi.fn(async () => SUB),
    unsubscribe: vi.fn(async () => undefined),
  }
  return push
}

async function setup(
  options: {
    push?: BrowserPush | undefined
    on?: boolean
    modes?: typeof DEFAULT_MODES
    reply?: boolean
  } = {},
) {
  const conn = new FakeConnection()
  const push = 'push' in options ? options.push : fakePush()
  render(<NotifySettings conn={conn} push={push} />)
  if (options.reply !== false) {
    await act(async () =>
      conn.last.resolve({
        t: 'push.info',
        re: 'r1',
        key: KEY,
        on: options.on ?? false,
        modes: options.modes ?? DEFAULT_MODES,
      }),
    )
  }
  return { conn, push, user: userEvent.setup() }
}

const lastRequest = (conn: FakeConnection) => conn.last.message

describe('NotifySettings', () => {
  it('asks the laptop for its key and the saved choice', async () => {
    const { conn } = await setup({ on: true, modes: { ...DEFAULT_MODES, done: 'quiet' } })
    expect(conn.waiting[0]?.message).toEqual({ t: 'push.get', re: 'r1' })
    expect(screen.getByRole('button', { name: 'Turn notifications off' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByLabelText('Claude Code finished')).toHaveValue('quiet')
    expect(screen.getByLabelText('Claude Code needs you')).toHaveValue('loud')
  })

  it('turns on: asks permission, subscribes with the laptop key and sends it over the session', async () => {
    const { conn, push, user } = await setup()
    await user.click(screen.getByRole('button', { name: 'Turn notifications on' }))
    await vi.waitFor(() => expect(conn.waiting).toHaveLength(2))
    expect(push?.subscribe).toHaveBeenCalledWith(KEY)
    expect(lastRequest(conn)).toEqual({ t: 'push.set', re: 'r2', sub: SUB, modes: DEFAULT_MODES })
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r2' }))
    expect(await screen.findByRole('button', { name: 'Turn notifications off' })).toBeEnabled()
  })

  it('says so when the phone blocks notifications, and sends nothing', async () => {
    const { conn, push, user } = await setup({ push: fakePush({ permission: 'denied' }) })
    await user.click(screen.getByRole('button', { name: 'Turn notifications on' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('blocked')
    expect(push?.subscribe).not.toHaveBeenCalled()
    expect(conn.waiting).toHaveLength(1)
  })

  it('says so when turning on fails', async () => {
    const push = fakePush()
    vi.mocked(push.subscribe).mockRejectedValue(new Error('no'))
    const { user } = await setup({ push })
    await user.click(screen.getByRole('button', { name: 'Turn notifications on' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not change')
    expect(screen.getByRole('button', { name: 'Turn notifications on' })).toBeEnabled()
  })

  it('turns off at the laptop and in the browser', async () => {
    const { conn, push, user } = await setup({ on: true })
    await user.click(screen.getByRole('button', { name: 'Turn notifications off' }))
    expect(lastRequest(conn)).toEqual({ t: 'push.off', re: 'r2' })
    await act(async () => conn.last.resolve({ t: 'ok', re: 'r2' }))
    await vi.waitFor(() => expect(push?.unsubscribe).toHaveBeenCalled())
    expect(await screen.findByRole('button', { name: 'Turn notifications on' })).toBeInTheDocument()
  })

  it('saves a choice per kind when on, and only remembers it when off', async () => {
    const on = await setup({ on: true })
    await on.user.selectOptions(screen.getByLabelText('A command finished'), 'off')
    expect(lastRequest(on.conn)).toEqual({
      t: 'push.modes',
      re: 'r2',
      modes: { ...DEFAULT_MODES, command: 'off' },
    })
  })

  it('keeps the choice for when it is turned on', async () => {
    const { conn, user } = await setup()
    await user.selectOptions(screen.getByLabelText('Claude Code needs you'), 'quiet')
    expect(conn.waiting).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Turn notifications on' }))
    await vi.waitFor(() => expect(conn.waiting).toHaveLength(2))
    expect(lastRequest(conn)).toMatchObject({ modes: { ...DEFAULT_MODES, needs: 'quiet' } })
  })

  it('says so when a choice could not be saved', async () => {
    const { conn, user } = await setup({ on: true })
    await user.selectOptions(screen.getByLabelText('Claude Code finished'), 'off')
    await act(async () => conn.last.reject(new Error('lost')))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save')
  })

  it('waits for the key before it can be turned on', async () => {
    await setup({ reply: false })
    expect(screen.getByRole('button', { name: 'Turn notifications on' })).toBeDisabled()
  })

  it('stays off when the laptop does not answer, or answers with something else', async () => {
    const conn = new FakeConnection()
    render(<NotifySettings conn={conn} push={fakePush()} />)
    await act(async () => conn.last.reject(new Error('timeout')))
    expect(screen.getByRole('button', { name: 'Turn notifications on' })).toBeDisabled()
    const other = new FakeConnection()
    render(<NotifySettings conn={other} push={fakePush()} />)
    await act(async () => other.last.resolve({ t: 'ok', re: 'r1' }))
    expect(screen.getAllByRole('button', { name: 'Turn notifications on' })[1]).toBeDisabled()
  })

  it('explains where the browser cannot do push', async () => {
    for (const push of [undefined, fakePush({ supported: false })]) {
      const { container } = render(<NotifySettings conn={new FakeConnection()} push={push} />)
      expect(container).toHaveTextContent('cannot show notifications here')
      expect(container.querySelector('button')).toBeNull()
    }
  })

  it('ignores an answer that arrives after it left', async () => {
    const conn = new FakeConnection()
    const view = render(<NotifySettings conn={conn} push={fakePush()} />)
    view.unmount()
    await act(async () =>
      conn.last.resolve({ t: 'push.info', re: 'r1', key: KEY, on: true, modes: DEFAULT_MODES }),
    )
  })
})
