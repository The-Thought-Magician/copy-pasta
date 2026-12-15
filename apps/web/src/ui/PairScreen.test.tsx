import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Camera } from '../camera.ts'
import { CameraError } from '../camera.ts'
import type { PairFailure, PairResult } from '../net/pairing.ts'
import { PairScreen } from './PairScreen.tsx'

function setup(options: { initialCode?: string; camera?: Camera } = {}) {
  let finish: ((result: PairResult) => void) | undefined
  let showCode: ((code: string) => void) | undefined
  const cancel = vi.fn()
  const pair = vi.fn((_text: string, onCode: (code: string) => void) => {
    showCode = onCode
    return {
      done: new Promise<PairResult>((resolve) => {
        finish = resolve
      }),
      cancel,
    }
  })
  const onPaired = vi.fn()
  const camera: Camera = options.camera ?? {
    open: async () => ({ stream: {} as MediaStream, read: () => 'scanned-code', stop: () => {} }),
  }
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  render(
    <PairScreen
      initialCode={options.initialCode}
      camera={camera}
      pair={pair}
      onPaired={onPaired}
    />,
  )
  return {
    pair,
    cancel,
    onPaired,
    user: userEvent.setup(),
    finish: (result: PairResult) => finish?.(result),
    showCode: (code: string) => showCode?.(code),
  }
}

describe('PairScreen', () => {
  it('tells the user what to do on the laptop and offers both ways in', () => {
    setup()
    expect(screen.getByRole('heading', { name: 'Pair with your laptop' })).toBeInTheDocument()
    expect(screen.getByText(/copypasta pair/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Scan QR code' })).toBeInTheDocument()
    expect(screen.getByLabelText('Pairing code')).toBeInTheDocument()
  })

  it('prefills a code that came in through the address and waits for a tap', () => {
    const s = setup({ initialCode: 'abc' })
    expect(screen.getByLabelText('Pairing code')).toHaveValue('abc')
    expect(s.pair).not.toHaveBeenCalled()
  })

  it('does not pair an empty code', async () => {
    const s = setup()
    expect(screen.getByRole('button', { name: 'Pair' })).toBeDisabled()
    expect(s.pair).not.toHaveBeenCalled()
  })

  it('pairs a pasted code, shows the check code and finishes', async () => {
    const s = setup()
    await s.user.click(screen.getByLabelText('Pairing code'))
    await s.user.paste('  pasted-code  ')
    await s.user.click(screen.getByRole('button', { name: 'Pair' }))
    expect(s.pair).toHaveBeenCalledWith('pasted-code', expect.any(Function))
    expect(screen.getByRole('status')).toHaveTextContent('Creating your passkey')

    s.showCode('482913')
    expect(await screen.findByRole('group', { name: 'Check code' })).toHaveTextContent('482 913')
    expect(screen.getByText('Check that your laptop shows the same code')).toBeInTheDocument()

    s.finish({ ok: true })
    await waitFor(() => expect(s.onPaired).toHaveBeenCalledOnce())
  })

  it('scans a code and waits for a tap before it asks for the passkey', async () => {
    const s = setup()
    await s.user.click(screen.getByRole('button', { name: 'Scan QR code' }))
    await waitFor(() => expect(screen.getByLabelText('Pairing code')).toHaveValue('scanned-code'))
    expect(screen.getByText('Code scanned. Tap Pair to continue.')).toBeInTheDocument()
    expect(s.pair).not.toHaveBeenCalled()
    await s.user.click(screen.getByRole('button', { name: 'Pair' }))
    expect(s.pair).toHaveBeenCalledWith('scanned-code', expect.any(Function))
  })

  it.each([
    [
      'denied',
      'Camera access was denied. Allow the camera in your browser settings, or paste the code instead.',
    ],
    ['unavailable', 'No camera is available. Paste the code instead.'],
  ] as const)('explains a %s camera and keeps the paste box', async (kind, text) => {
    const s = setup({
      camera: {
        open: async () => {
          throw new CameraError(kind)
        },
      },
    })
    await s.user.click(screen.getByRole('button', { name: 'Scan QR code' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(screen.getByLabelText('Pairing code')).toBeInTheDocument()
    expect(screen.queryByLabelText('Camera view')).toBeNull()
  })

  it('closes the scanner on request', async () => {
    const s = setup({
      camera: {
        open: async () => ({ stream: {} as MediaStream, read: () => undefined, stop: () => {} }),
      },
    })
    await s.user.click(screen.getByRole('button', { name: 'Scan QR code' }))
    expect(screen.getByLabelText('Camera view')).toBeInTheDocument()
    await s.user.click(screen.getByRole('button', { name: 'Stop scanning' }))
    expect(screen.queryByLabelText('Camera view')).toBeNull()
  })

  it.each<[PairFailure, RegExp]>([
    ['invalid', /That code is not valid/],
    ['expired', /That code has expired/],
    ['passkey-cancelled', /The passkey was cancelled/],
    ['passkey-failed', /The passkey could not be created/],
    ['unsupported', /cannot create passkeys/],
    ['refused', /The laptop refused this phone/],
    ['offline', /The laptop is offline/],
    ['connection', /Could not reach the laptop/],
    ['storage', /Could not save the pairing/],
    ['failed', /Pairing failed/],
  ])('says what happened for %s and lets the user try again', async (reason, text) => {
    const s = setup({ initialCode: 'abc' })
    await s.user.click(screen.getByRole('button', { name: 'Pair' }))
    s.finish({ ok: false, reason })
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    await s.user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByLabelText('Pairing code')).toHaveValue('abc')
  })

  it('goes back quietly when the user cancels', async () => {
    const s = setup({ initialCode: 'abc' })
    await s.user.click(screen.getByRole('button', { name: 'Pair' }))
    s.showCode('111222')
    await s.user.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(s.cancel).toHaveBeenCalledOnce()
    s.finish({ ok: false, reason: 'cancelled' })
    expect(await screen.findByLabelText('Pairing code')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
