import { describe, expect, it, vi } from 'vitest'
import { browserSaveDeps, safeFileName, saveBlob } from './save.ts'

describe('safeFileName', () => {
  it.each([
    ['report.pdf', 'report.pdf'],
    ['../../etc/passwd', '.._.._etc_passwd'.replace(/^\.+/, '')],
    ['a\\b:c*d?"e<f>g|h', 'a_b_c_d__e_f_g_h'],
    ['  .hidden  ', 'hidden'],
    ['', 'file'],
    ['...', 'file'],
    ['tab\tname\u0000', 'tab_name_'],
  ])('turns %j into %j', (input, expected) => {
    expect(safeFileName(input)).toBe(expected)
  })

  it('keeps names under 255 characters', () => {
    expect(safeFileName('x'.repeat(400))).toHaveLength(255)
  })
})

function env(options: { canShare?: boolean; shareFails?: string } = {}) {
  const clicks: { href: string; download: string }[] = []
  const revoke = vi.fn()
  const share = vi.fn(async () => {
    if (options.shareFails) throw Object.assign(new Error('x'), { name: options.shareFails })
  })
  return {
    clicks,
    revoke,
    share,
    deps: {
      createObjectURL: () => 'blob:abc',
      revokeObjectURL: revoke,
      click: (link: { href: string; download: string }) => clicks.push({ ...link }),
      navigator: {
        canShare: options.canShare === undefined ? undefined : () => options.canShare as boolean,
        share,
      },
      schedule: (task: () => void) => task(),
    },
  }
}

describe('saveBlob', () => {
  const blob = new Blob(['hi'])

  it('opens the share sheet where files can be shared', async () => {
    const e = env({ canShare: true })
    await saveBlob(blob, 'a/b.txt', e.deps)
    expect(e.share).toHaveBeenCalledOnce()
    const arg = (e.share.mock.calls[0] as unknown as [{ files: File[] }])[0]
    expect(arg.files[0]?.name).toBe('a_b.txt')
    expect(e.clicks).toEqual([])
  })

  it('downloads through a link when files cannot be shared', async () => {
    const e = env({ canShare: false })
    await saveBlob(blob, 'a.txt', e.deps)
    expect(e.clicks).toEqual([{ href: 'blob:abc', download: 'a.txt' }])
    expect(e.revoke).toHaveBeenCalledWith('blob:abc')
    expect(e.share).not.toHaveBeenCalled()
  })

  it('downloads through a link when the browser cannot share at all', async () => {
    const e = env()
    await saveBlob(blob, 'a.txt', e.deps)
    expect(e.clicks).toHaveLength(1)
  })

  it('does nothing more when the user closes the share sheet', async () => {
    const e = env({ canShare: true, shareFails: 'AbortError' })
    await saveBlob(blob, 'a.txt', e.deps)
    expect(e.clicks).toEqual([])
  })

  it('falls back to a download when sharing fails for another reason', async () => {
    const e = env({ canShare: true, shareFails: 'NotAllowedError' })
    await saveBlob(blob, 'a.txt', e.deps)
    expect(e.clicks).toHaveLength(1)
  })
})

describe('browserSaveDeps', () => {
  it('clicks a temporary link and removes it', () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      expect(this.download).toBe('a.txt')
      expect(this.href).toBe('blob:abc')
      expect(document.body.contains(this)).toBe(true)
    })
    const url = { createObjectURL: () => 'blob:abc', revokeObjectURL: vi.fn() }
    const timers: (() => void)[] = []
    const deps = browserSaveDeps(document, { share: vi.fn() }, url, (task) => timers.push(task))
    deps.click({ href: 'blob:abc', download: 'a.txt' })
    expect(click).toHaveBeenCalledOnce()
    expect(document.querySelector('a')).toBeNull()
    expect(deps.createObjectURL(new Blob([]))).toBe('blob:abc')
    deps.revokeObjectURL('blob:abc')
    expect(url.revokeObjectURL).toHaveBeenCalledWith('blob:abc')
    deps.schedule(() => {})
    expect(timers).toHaveLength(1)
    click.mockRestore()
  })
})
