import { generateIdentity } from '@copy-pasta/protocol'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { FakeViewport, fakeTerminals } from '../../test/fake-terminal.ts'
import { fakeTransfers } from '../../test/fake-transfers.ts'
import { FakeScheduler } from '../../test/scheduler.ts'
import type { Credentials } from '../storage.ts'
import { App } from './App.tsx'

async function credentials(): Promise<Credentials> {
  const identity = await generateIdentity()
  return {
    deviceId: 'dev1',
    deviceKey: identity.privateKey,
    devicePublicKey: identity.publicKey,
    agentKey: identity.publicKey,
    credentialId: 'c',
    token: 't',
  }
}

async function setup(
  options: { standalone?: boolean; paired?: boolean; initialCode?: string } = {},
) {
  const creds = await credentials()
  const conn = new FakeConnection()
  const start = vi.spyOn(conn, 'start')
  const stop = vi.spyOn(conn, 'stop')
  const files = fakeTransfers()
  const terminals = fakeTerminals()
  const viewport = new FakeViewport()
  const scheduler = new FakeScheduler()
  const startSession = vi.fn(() => ({
    conn,
    transfers: files.transfers,
    save: async () => {},
    createTerminal: terminals.create,
    viewport,
    clipboard: { readText: async () => '', writeText: async () => {} },
    schedule: scheduler.schedule,
  }))
  const forget = vi.fn(async () => {})
  const loadCredentials = vi.fn(async () => creds)
  let finish: ((ok: boolean) => void) | undefined
  const pair = vi.fn(() => ({
    done: new Promise<{ ok: true } | { ok: false; reason: 'failed' }>((resolve) => {
      finish = (ok) => resolve(ok ? { ok: true } : { ok: false, reason: 'failed' })
    }),
    cancel: () => {},
  }))
  render(
    <App
      standalone={options.standalone ?? true}
      platform="ios"
      initialCode={options.initialCode}
      credentials={options.paired ? creds : undefined}
      camera={{
        open: async () => ({ stream: {} as MediaStream, read: () => undefined, stop: () => {} }),
      }}
      pair={pair}
      loadCredentials={loadCredentials}
      startSession={startSession}
      forget={forget}
    />,
  )
  return {
    conn,
    start,
    stop,
    startSession,
    forget,
    loadCredentials,
    pair,
    finish: (ok: boolean) => finish?.(ok),
    user: userEvent.setup(),
  }
}

describe('App', () => {
  it('asks the user to add it to the home screen first, with a way to carry on', async () => {
    const s = await setup({ standalone: false })
    expect(
      screen.getByRole('heading', { name: 'Add copy-pasta to your home screen' }),
    ).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'Continue in the browser' }))
    expect(screen.getByRole('heading', { name: 'Pair with your laptop' })).toBeInTheDocument()
  })

  it('goes straight to pairing when installed and not yet paired', async () => {
    await setup({ initialCode: 'abc' })
    expect(screen.getByRole('heading', { name: 'Pair with your laptop' })).toBeInTheDocument()
    expect(screen.getByLabelText('Pairing code')).toHaveValue('abc')
  })

  it('does not nag a paired phone that is opened in a browser tab', async () => {
    const s = await setup({ standalone: false, paired: true })
    expect(screen.queryByRole('heading', { name: 'Add copy-pasta to your home screen' })).toBeNull()
    expect(s.start).toHaveBeenCalledOnce()
  })

  it('starts the connection for a paired phone and stops it when closed', async () => {
    const s = await setup({ paired: true })
    expect(s.startSession).toHaveBeenCalledOnce()
    expect(s.start).toHaveBeenCalledOnce()
    expect(screen.getByRole('status')).toHaveTextContent('Connected to LAPTOP')
  })

  it('moves from pairing to the session when pairing succeeds', async () => {
    const s = await setup({ initialCode: 'abc' })
    await s.user.click(screen.getByRole('button', { name: 'Pair' }))
    expect(s.pair).toHaveBeenCalled()
    await act(async () => s.finish(true))
    await waitFor(() => expect(s.start).toHaveBeenCalledOnce())
    expect(s.loadCredentials).toHaveBeenCalledOnce()
    expect(await screen.findByRole('tab', { name: 'Clipboard' })).toBeInTheDocument()
  })

  it('forgets the laptop and returns to pairing', async () => {
    const s = await setup({ paired: true })
    await s.user.click(screen.getByText('Settings'))
    await s.user.click(screen.getByRole('button', { name: 'Forget this laptop' }))
    await s.user.click(screen.getByRole('button', { name: 'Forget' }))
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Pair with your laptop' })).toBeInTheDocument(),
    )
    expect(s.forget).toHaveBeenCalledOnce()
    expect(s.stop).toHaveBeenCalled()
  })
})
