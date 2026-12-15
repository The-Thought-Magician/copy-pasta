export type SaveDeps = {
  createObjectURL(blob: Blob): string
  revokeObjectURL(url: string): void
  click(link: { href: string; download: string }): void
  navigator: {
    canShare?: ((data: { files: File[] }) => boolean) | undefined
    share(data: { files: File[] }): Promise<void>
  }
  schedule(task: () => void): void
}

const UNSAFE = '\\/:*?"<>|'
const SPACE = 32
const MAX_NAME = 255

export function safeFileName(name: string): string {
  const safe = [...name]
    .map((ch) => (UNSAFE.includes(ch) || ch.charCodeAt(0) < SPACE ? '_' : ch))
    .join('')
  const cleaned = safe.trim().replace(/^\.+/, '').trim().slice(0, MAX_NAME)
  return cleaned || 'file'
}

export async function saveBlob(blob: Blob, name: string, deps: SaveDeps): Promise<void> {
  const fileName = safeFileName(name)
  const file = new File([blob], fileName, { type: blob.type })
  if (deps.navigator.canShare?.({ files: [file] })) {
    try {
      await deps.navigator.share({ files: [file] })
      return
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
    }
  }
  const href = deps.createObjectURL(blob)
  deps.click({ href, download: fileName })
  deps.schedule(() => deps.revokeObjectURL(href))
}

export function browserSaveDeps(
  doc: Document,
  nav: SaveDeps['navigator'],
  url: Pick<SaveDeps, 'createObjectURL' | 'revokeObjectURL'>,
  schedule: SaveDeps['schedule'],
): SaveDeps {
  return {
    createObjectURL: (blob) => url.createObjectURL(blob),
    revokeObjectURL: (href) => url.revokeObjectURL(href),
    click(link) {
      const anchor = doc.createElement('a')
      anchor.href = link.href
      anchor.download = link.download
      doc.body.append(anchor)
      anchor.click()
      anchor.remove()
    },
    navigator: nav,
    schedule,
  }
}
