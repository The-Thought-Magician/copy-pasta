import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { createUnixLinks, createWindowsLinks } from './links.ts'

const HREF = 'https://example.com/a?b=1&c=2%20x#y'

describe('Windows links', () => {
  it('gives the link to rundll32 as one argument, with no shell', async () => {
    const fake = new FakeRun()
    await createWindowsLinks(fake.run).open(HREF)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.file).toBe('/mnt/c/Windows/System32/rundll32.exe')
    expect(fake.calls[0]?.args).toEqual(['url.dll,FileProtocolHandler', HREF])
    expect(fake.calls[0]?.options.cwd).toBe('/mnt/c')
  })

  it('fails when rundll32 fails or cannot start', async () => {
    const fake = new FakeRun()
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(createWindowsLinks(fake.run).open(HREF)).rejects.toThrow('link')
    fake.results.push(new Error('spawn'))
    await expect(createWindowsLinks(fake.run).open(HREF)).rejects.toThrow('spawn')
  })
})

describe('Unix links', () => {
  const env = { DISPLAY: ':0' }

  it('opens with xdg-open on Linux and does not wait for the browser output', async () => {
    const fake = new FakeRun()
    await createUnixLinks('linux', fake.run, env).open(HREF)
    expect(fake.calls[0]?.file).toBe('xdg-open')
    expect(fake.calls[0]?.args).toEqual([HREF])
    expect(fake.calls[0]?.options.quiet).toBe(true)
    expect(fake.calls[0]?.options.env).toBe(env)
  })

  it('opens with open on macOS', async () => {
    const fake = new FakeRun()
    await createUnixLinks('darwin', fake.run, env).open(HREF)
    expect(fake.calls[0]?.file).toBe('open')
    expect(fake.calls[0]?.args).toEqual([HREF])
    expect(fake.calls[0]?.options.quiet).toBe(false)
  })

  it('fails when the opener fails', async () => {
    const fake = new FakeRun()
    fake.results.push({ code: 3, stdout: '', stderr: '' })
    await expect(createUnixLinks('linux', fake.run, env).open(HREF)).rejects.toThrow('link')
  })
})
