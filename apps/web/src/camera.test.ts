import { describe, expect, it, vi } from 'vitest'
import { CameraError, createCamera, decodeQr } from './camera.ts'

function fakeStream() {
  const stop = vi.fn()
  return { stream: { getTracks: () => [{ stop }, { stop }] } as unknown as MediaStream, stop }
}

function fakeVideo(width = 1280, height = 720, readyState = 4) {
  return { videoWidth: width, videoHeight: height, readyState } as unknown as HTMLVideoElement
}

function setup(options: { reject?: string; mediaDevices?: false; context?: boolean } = {}) {
  const { stream, stop } = fakeStream()
  const getUserMedia = vi.fn(async () => {
    if (options.reject) throw Object.assign(new Error('x'), { name: options.reject })
    return stream
  })
  const drawImage = vi.fn()
  const image = { data: new Uint8ClampedArray(4), width: 640, height: 360 }
  const getImageData = vi.fn(() => image)
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => (options.context === false ? null : { drawImage, getImageData }),
  }
  const doc = { createElement: () => canvas } as unknown as Document
  const decode = vi.fn((): string | undefined => undefined)
  const camera = createCamera({
    mediaDevices: options.mediaDevices === false ? undefined : { getUserMedia },
    decode,
    doc,
  })
  return { camera, getUserMedia, stop, drawImage, getImageData, decode, canvas, stream }
}

describe('createCamera', () => {
  it('asks for the back camera without audio', async () => {
    const s = setup()
    const session = await s.camera.open()
    expect(s.getUserMedia).toHaveBeenCalledWith({
      video: { facingMode: 'environment' },
      audio: false,
    })
    expect(session.stream).toBe(s.stream)
  })

  it.each(['NotAllowedError', 'SecurityError'])('reports %s as denied', async (name) => {
    const s = setup({ reject: name })
    await expect(s.camera.open()).rejects.toMatchObject({ kind: 'denied' })
  })

  it('reports any other failure as unavailable', async () => {
    const s = setup({ reject: 'NotFoundError' })
    const error = await s.camera.open().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CameraError)
    expect(error).toMatchObject({ kind: 'unavailable' })
  })

  it('reports a browser without a camera API as unavailable', async () => {
    const s = setup({ mediaDevices: false })
    await expect(s.camera.open()).rejects.toMatchObject({ kind: 'unavailable' })
  })

  it('stops every track', async () => {
    const s = setup()
    ;(await s.camera.open()).stop()
    expect(s.stop).toHaveBeenCalledTimes(2)
  })

  it('draws a scaled frame and returns the decoded text', async () => {
    const s = setup()
    s.decode.mockReturnValueOnce('hello')
    const session = await s.camera.open()
    expect(session.read(fakeVideo())).toBe('hello')
    expect(s.canvas.width).toBe(640)
    expect(s.canvas.height).toBe(360)
    expect(s.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 640, 360)
    expect(s.decode).toHaveBeenCalledWith(expect.any(Uint8ClampedArray), 640, 360)
  })

  it('does not scale a small frame up', async () => {
    const s = setup()
    const session = await s.camera.open()
    session.read(fakeVideo(320, 240))
    expect(s.canvas.width).toBe(320)
    expect(s.canvas.height).toBe(240)
  })

  it('returns nothing while the video has no frame yet', async () => {
    const s = setup()
    const session = await s.camera.open()
    expect(session.read(fakeVideo(0, 0, 4))).toBeUndefined()
    expect(session.read(fakeVideo(640, 480, 1))).toBeUndefined()
    expect(s.drawImage).not.toHaveBeenCalled()
  })

  it('returns nothing when the page cannot draw to a canvas', async () => {
    const s = setup({ context: false })
    const session = await s.camera.open()
    expect(session.read(fakeVideo())).toBeUndefined()
  })
})

describe('decodeQr', () => {
  it('returns nothing for an image without a code', () => {
    expect(decodeQr(new Uint8ClampedArray(40 * 40 * 4).fill(255), 40, 40)).toBeUndefined()
  })
})
