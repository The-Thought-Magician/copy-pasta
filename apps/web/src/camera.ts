import jsQR from 'jsqr'

export type CameraSession = {
  stream: MediaStream
  read(video: HTMLVideoElement): string | undefined
  stop(): void
}

export type Camera = { open(): Promise<CameraSession> }

export class CameraError extends Error {
  readonly kind: 'denied' | 'unavailable'

  constructor(kind: CameraError['kind']) {
    super(kind)
    this.kind = kind
  }
}

const MAX_WIDTH = 640
const HAVE_CURRENT_DATA = 2
const DENIED = ['NotAllowedError', 'SecurityError']

export function decodeQr(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): string | undefined {
  return jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data
}

export function createCamera(deps: {
  mediaDevices: Pick<MediaDevices, 'getUserMedia'> | undefined
  decode(data: Uint8ClampedArray, width: number, height: number): string | undefined
  doc: Document
}): Camera {
  return {
    async open() {
      if (!deps.mediaDevices) throw new CameraError('unavailable')
      let stream: MediaStream
      try {
        stream = await deps.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        })
      } catch (error) {
        throw new CameraError(
          error instanceof Error && DENIED.includes(error.name) ? 'denied' : 'unavailable',
        )
      }
      const canvas = deps.doc.createElement('canvas')
      return {
        stream,
        read(video) {
          if (video.readyState < HAVE_CURRENT_DATA || !video.videoWidth) return undefined
          const scale = Math.min(1, MAX_WIDTH / video.videoWidth)
          canvas.width = Math.round(video.videoWidth * scale)
          canvas.height = Math.round(video.videoHeight * scale)
          const context = canvas.getContext('2d', { willReadFrequently: true })
          if (!context) return undefined
          context.drawImage(video, 0, 0, canvas.width, canvas.height)
          const frame = context.getImageData(0, 0, canvas.width, canvas.height)
          return deps.decode(frame.data, frame.width, frame.height)
        },
        stop() {
          for (const track of stream.getTracks()) track.stop()
        },
      }
    },
  }
}
