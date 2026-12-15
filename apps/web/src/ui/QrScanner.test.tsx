import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Camera, CameraError } from '../camera.ts'
import { QrScanner } from './QrScanner.tsx'

afterEach(() => vi.restoreAllMocks())

function setup(reads: (string | undefined)[], open?: Camera['open']) {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  const stop = vi.fn()
  const stream = {} as MediaStream
  const read = vi.fn(() => reads.shift())
  const camera: Camera = { open: open ?? (async () => ({ stream, read, stop })) }
  const onCode = vi.fn()
  const onProblem = vi.fn()
  const view = render(
    <QrScanner camera={camera} onCode={onCode} onProblem={onProblem} pollMs={5} />,
  )
  return { onCode, onProblem, stop, read, stream, view }
}

describe('QrScanner', () => {
  it('shows the camera and reports the first code it reads, then stops', async () => {
    const s = setup([undefined, 'the-code', 'another'])
    await waitFor(() => expect(s.onCode).toHaveBeenCalledWith('the-code'))
    expect(screen.getByLabelText('Camera view')).toBeInTheDocument()
    await waitFor(() => expect(s.stop).toHaveBeenCalled())
    expect(s.onCode).toHaveBeenCalledOnce()
    expect(s.read).toHaveBeenCalledTimes(2)
  })

  it('connects the stream to the video element', async () => {
    const s = setup([])
    await waitFor(() => expect(s.read).toHaveBeenCalled())
    expect((screen.getByLabelText('Camera view') as HTMLVideoElement).srcObject).toBe(s.stream)
  })

  it('stops the camera when it is removed', async () => {
    const s = setup([])
    await waitFor(() => expect(s.read).toHaveBeenCalled())
    s.view.unmount()
    expect(s.stop).toHaveBeenCalled()
  })

  it.each(['denied', 'unavailable'] as const)('reports a %s camera', async (kind) => {
    const s = setup([], async () => {
      throw new CameraError(kind)
    })
    await waitFor(() => expect(s.onProblem).toHaveBeenCalledWith(kind))
  })

  it('reports an unexpected camera error as unavailable', async () => {
    const s = setup([], async () => {
      throw new Error('boom')
    })
    await waitFor(() => expect(s.onProblem).toHaveBeenCalledWith('unavailable'))
  })

  it('releases a camera that opened after the component was removed', async () => {
    let finish: (() => void) | undefined
    const stop = vi.fn()
    const camera: Camera = {
      open: () =>
        new Promise((resolve) => {
          finish = () => resolve({ stream: {} as MediaStream, read: () => undefined, stop })
        }),
    }
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    const view = render(<QrScanner camera={camera} onCode={() => {}} onProblem={() => {}} />)
    view.unmount()
    finish?.()
    await waitFor(() => expect(stop).toHaveBeenCalled())
  })

  it('ignores a failure that arrives after the component was removed', async () => {
    let fail: (() => void) | undefined
    const onProblem = vi.fn()
    const camera: Camera = {
      open: () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new CameraError('denied'))
        }),
    }
    const view = render(<QrScanner camera={camera} onCode={() => {}} onProblem={onProblem} />)
    view.unmount()
    fail?.()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(onProblem).not.toHaveBeenCalled()
  })
})
