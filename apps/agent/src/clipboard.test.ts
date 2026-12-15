import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { createClipboard, POWERSHELL } from './clipboard.ts'

const SECRET_FORMATS = [
  'ExcludeClipboardContentFromMonitorProcessing',
  'CanIncludeInClipboardHistory',
  'CanUploadToCloudClipboard',
]

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

function setup() {
  const fake = new FakeRun()
  return { fake, clipboard: createClipboard(fake.run) }
}

const GUARDED = /^try \{ [^\n]* \} catch \{ exit 1 \}; exit 0\n$/

describe('clipboard.set', () => {
  it('wraps every script so that any failing line exits 1 and success exits 0', async () => {
    const fake = new FakeRun()
    fake.results.push({ code: 0, stdout: '0\n\n', stderr: '' })
    for (let i = 0; i < 3; i++) fake.results.push({ code: 0, stdout: '', stderr: '' })
    const clipboard = createClipboard(fake.run)
    await clipboard.get()
    await clipboard.set('x', false)
    await clipboard.set('x', true)
    await clipboard.set('', false)
    expect(fake.calls).toHaveLength(4)
    for (const call of fake.calls) expect(call.options.input).toMatch(GUARDED)
  })

  it('runs PowerShell with the script on stdin and nothing in the arguments', async () => {
    const { fake, clipboard } = setup()
    await clipboard.set('hello', false)
    const call = fake.calls[0]
    expect(call?.file).toBe(POWERSHELL)
    expect(call?.args).toEqual(['-NoProfile', '-NonInteractive', '-Sta', '-Command', '-'])
    expect(call?.options.cwd).toBe('/mnt/c')
    expect(call?.options.input).toContain(b64('hello'))
  })

  it.each([
    ['plain', 'hello'],
    ['quotes', `it's "quoted" \`tick\``],
    ['shell and PowerShell syntax', "$(Get-Date); rm -rf / '; Remove-Item *"],
    ['CRLF and newlines', 'a\r\nb\nc\r'],
    ['leading and trailing space', '  padded \t '],
    ['unicode', 'café 中文 \u{1f600}'],
    ['blank lines', '\n\n\n'],
  ])('carries %s text only as base64', async (_name, text) => {
    const { fake, clipboard } = setup()
    await clipboard.set(text, false)
    const script = fake.calls[0]?.options.input ?? ''
    expect(script).toContain(`'${b64(text)}'`)
    expect(script).not.toContain(text)
    expect(script).toMatch(/^[\x20-\x7e\n]*$/)
  })

  it('does not mark ordinary text as secret', async () => {
    const { fake, clipboard } = setup()
    await clipboard.set('hello', false)
    for (const format of SECRET_FORMATS) expect(fake.calls[0]?.options.input).not.toContain(format)
  })

  it('keeps secrets out of clipboard history and cloud sync', async () => {
    const { fake, clipboard } = setup()
    await clipboard.set('hunter2', true)
    const script = fake.calls[0]?.options.input ?? ''
    for (const format of SECRET_FORMATS) expect(script).toContain(`'${format}'`)
    expect(script).toMatch(
      /'CanIncludeInClipboardHistory', \(\[System\.IO\.MemoryStream\]::new\(\[byte\[\]\]@\(0,0,0,0\)\)\)/,
    )
    expect(script).toMatch(
      /'CanUploadToCloudClipboard', \(\[System\.IO\.MemoryStream\]::new\(\[byte\[\]\]@\(0,0,0,0\)\)\)/,
    )
    expect(script).not.toContain('hunter2')
  })

  it.each([false, true])('clears the clipboard for empty text (secret %s)', async (secret) => {
    const { fake, clipboard } = setup()
    await clipboard.set('', secret)
    const script = fake.calls[0]?.options.input ?? ''
    expect(script).toContain('[System.Windows.Forms.Clipboard]::Clear()')
    expect(script).not.toContain('SetText')
  })

  it('fails when PowerShell exits with an error', async () => {
    const { fake, clipboard } = setup()
    fake.results.push({ code: 1, stdout: '', stderr: 'denied' })
    await expect(clipboard.set('x', false)).rejects.toThrow('clipboard write failed')
  })

  it('fails when PowerShell cannot be started', async () => {
    const { fake, clipboard } = setup()
    fake.results.push(new Error('ENOENT'))
    await expect(clipboard.set('x', false)).rejects.toThrow('ENOENT')
  })
})

describe('clipboard.get', () => {
  it('decodes text and reads the secret flag', async () => {
    const { fake, clipboard } = setup()
    fake.results.push({ code: 0, stdout: `0\r\n${b64('hi there')}\r\n`, stderr: '' })
    expect(await clipboard.get()).toEqual({ text: 'hi there', secret: false })
    expect(fake.calls[0]?.options.input).toContain('GetText')
    expect(fake.calls[0]?.options.input).toContain('ExcludeClipboardContentFromMonitorProcessing')
  })

  it('keeps unicode, CRLF and edge whitespace', async () => {
    const { fake, clipboard } = setup()
    const text = ' café \u{1f600}\r\n\t '
    fake.results.push({ code: 0, stdout: `1\n${b64(text)}\n`, stderr: '' })
    expect(await clipboard.get()).toEqual({ text, secret: true })
  })

  it('returns an empty string for an empty clipboard', async () => {
    const { fake, clipboard } = setup()
    fake.results.push({ code: 0, stdout: '0\r\n\r\n', stderr: '' })
    expect(await clipboard.get()).toEqual({ text: '', secret: false })
    fake.results.push({ code: 0, stdout: '0\r\n', stderr: '' })
    expect(await clipboard.get()).toEqual({ text: '', secret: false })
  })

  it.each([['nonsense'], ['2\nAAAA'], ['0\n!!!'], ['0\nAAAA\nextra']])(
    'refuses unexpected output %j',
    async (stdout) => {
      const { fake, clipboard } = setup()
      fake.results.push({ code: 0, stdout, stderr: '' })
      await expect(clipboard.get()).rejects.toThrow('unexpected clipboard output')
    },
  )

  it('fails when PowerShell exits with an error', async () => {
    const { fake, clipboard } = setup()
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(clipboard.get()).rejects.toThrow('clipboard read failed')
  })
})
