import { MAX_TEXT } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { createClipboard, POWERSHELL } from './clipboard.ts'

const SECRET_FORMATS = [
  'ExcludeClipboardContentFromMonitorProcessing',
  'CanIncludeInClipboardHistory',
  'CanUploadToCloudClipboard',
]

const GUID = '{0A1B2C3D-4E5F-6789-ABCD-EF0123456789}'
const GUID2 = '{11111111-2222-3333-4444-555555555555}'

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
    fake.results.push({ code: 0, stdout: 'ok\n', stderr: '' })
    await clipboard.history()
    fake.results.push({ code: 0, stdout: 'gone\n', stderr: '' })
    await clipboard.historyItem(GUID)
    expect(fake.calls).toHaveLength(6)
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

function reply(...lines: string[]) {
  return { code: 0, stdout: `${lines.join('\r\n')}\r\n`, stderr: '' }
}

const item = (id: string, kind: string, at: number, text = '') => `${id} ${kind} ${at} ${b64(text)}`

describe('clipboard.history', () => {
  it('reads the history with the script on stdin and the same arguments as the clipboard', async () => {
    const { fake, clipboard } = setup()
    fake.results.push(reply('ok'))
    await clipboard.history()
    const call = fake.calls[0]
    expect(call?.file).toBe(POWERSHELL)
    expect(call?.args).toEqual(['-NoProfile', '-NonInteractive', '-Sta', '-Command', '-'])
    expect(call?.options).toMatchObject({ cwd: '/mnt/c', timeoutMs: 20_000 })
    expect(call?.options.input).toMatch(GUARDED)
    for (const part of [
      'System.Runtime.WindowsRuntime',
      'Windows.ApplicationModel.DataTransfer.Clipboard,',
      'IsHistoryEnabled()',
      'GetHistoryItemsAsync()',
      'GetTextAsync()',
      'AsTask',
    ]) {
      expect(call?.options.input).toContain(part)
    }
  })

  it('waits within one budget that ends before the phone gives up', async () => {
    const { fake, clipboard } = setup()
    fake.results.push(reply('ok'))
    await clipboard.history()
    expect(fake.calls[0]?.options.input).toContain('10000 - $sw.ElapsedMilliseconds')
    expect(fake.calls[0]?.options.input).not.toMatch(/\.Wait\(\d/)
  })

  it('lists text, image and other items in the order Windows gives them', async () => {
    const { fake, clipboard } = setup()
    fake.results.push(
      reply(
        'ok',
        item(GUID, 'text', 1_700_000_000_000, 'café 中文 \u{1f600}\r\nsecond line'),
        item(GUID2, 'image', 1_699_999_999_000),
        item('{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}', 'other', 5),
      ),
    )
    expect(await clipboard.history()).toEqual({
      state: 'available',
      items: [
        {
          id: GUID,
          kind: 'text',
          at: 1_700_000_000_000,
          preview: 'café 中文 \u{1f600}\r\nsecond line',
          cut: false,
        },
        { id: GUID2, kind: 'image', at: 1_699_999_999_000, preview: '', cut: false },
        {
          id: '{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}',
          kind: 'other',
          at: 5,
          preview: '',
          cut: false,
        },
      ],
    })
  })

  it('keeps a text item with no text', async () => {
    const { fake, clipboard } = setup()
    fake.results.push({ code: 0, stdout: `ok\n${GUID} text 7 \n`, stderr: '' })
    expect((await clipboard.history()).items).toEqual([
      { id: GUID, kind: 'text', at: 7, preview: '', cut: false },
    ])
  })

  it('never shows text for an image or other item, whatever the laptop sent', async () => {
    const { fake, clipboard } = setup()
    fake.results.push(
      reply('ok', item(GUID, 'image', 1, 'leaked'), item(GUID2, 'other', 2, 'leaked')),
    )
    const { items } = await clipboard.history()
    expect(items.map((entry) => entry.preview)).toEqual(['', ''])
  })

  it('cuts a long preview at 200 characters and says so', async () => {
    const { fake, clipboard } = setup()
    fake.results.push(
      reply('ok', item(GUID, 'text', 1, 'a'.repeat(201)), item(GUID2, 'text', 2, 'b'.repeat(200))),
    )
    const { items } = await clipboard.history()
    expect(items[0]).toMatchObject({ preview: 'a'.repeat(200), cut: true })
    expect(items[1]).toMatchObject({ preview: 'b'.repeat(200), cut: false })
  })

  it('does not split a surrogate pair when it cuts', async () => {
    const { fake, clipboard } = setup()
    const text = `${'a'.repeat(199)}\u{1f600}tail`
    fake.results.push(reply('ok', item(GUID, 'text', 1, text)))
    const [first] = (await clipboard.history()).items
    expect(first?.preview).toBe('a'.repeat(199))
    expect(first?.cut).toBe(true)
  })

  it('keeps at most 25 items', async () => {
    const { fake, clipboard } = setup()
    const lines = Array.from({ length: 30 }, (_, n) =>
      item(`{0000000${String(n % 10)}-0000-0000-0000-000000000000}`, 'text', n, `t${n}`),
    )
    fake.results.push(reply('ok', ...lines))
    const { items } = await clipboard.history()
    expect(items).toHaveLength(25)
    expect(items[24]?.preview).toBe('t24')
  })

  it('drops one malformed line and keeps the rest', async () => {
    const { fake, clipboard } = setup()
    fake.results.push(
      reply(
        'ok',
        item(GUID, 'text', 1, 'first'),
        'garbage',
        item('{bad}', 'text', 2, 'bad id'),
        `${GUID} video 3 AAAA`,
        item(GUID2, 'text', 4, 'last'),
      ),
    )
    const { items } = await clipboard.history()
    expect(items.map((entry) => entry.preview)).toEqual(['first', 'last'])
  })

  it.each(['off', 'unsupported'] as const)('reports history that is %s', async (state) => {
    const { fake, clipboard } = setup()
    fake.results.push(reply(state))
    expect(await clipboard.history()).toEqual({ state, items: [] })
  })

  it.each([[''], ['nonsense'], ['gone']])('refuses unexpected output %j', async (stdout) => {
    const { fake, clipboard } = setup()
    fake.results.push({ code: 0, stdout, stderr: '' })
    await expect(clipboard.history()).rejects.toThrow('unexpected history output')
  })

  it('fails when PowerShell exits with an error, without the output in the message', async () => {
    const { fake, clipboard } = setup()
    fake.results.push({ code: 1, stdout: b64('private text'), stderr: 'private text' })
    await expect(clipboard.history()).rejects.toThrow(/^clipboard history failed$/)
  })

  it('fails when PowerShell cannot be started', async () => {
    const { fake, clipboard } = setup()
    fake.results.push(new Error('ENOENT'))
    await expect(clipboard.history()).rejects.toThrow('ENOENT')
  })
})

describe('clipboard.historyItem', () => {
  it('puts only a checked id in the script and finds the item by it', async () => {
    const { fake, clipboard } = setup()
    fake.results.push(reply('ok', b64('whole text')))
    expect(await clipboard.historyItem(GUID)).toEqual({ status: 'ok', text: 'whole text' })
    const script = fake.calls[0]?.options.input ?? ''
    expect(script).toContain(`$_.Id -eq '${GUID}'`)
    expect(script).toContain('GetTextAsync()')
    expect(script).toContain(`-gt ${MAX_TEXT}`)
    expect(script).toMatch(GUARDED)
    expect(fake.calls[0]?.options).toMatchObject({ cwd: '/mnt/c', timeoutMs: 20_000 })
  })

  it.each([
    ['a quote', `{0A1B2C3D-4E5F-6789-ABCD-EF012345678'}`],
    ['a command', `${GUID}; Remove-Item *`],
    ['text that is not a GUID', 'x'],
    ['no braces', GUID.slice(1, -1)],
    ['nothing', ''],
  ])('never runs PowerShell for an id with %s', async (_name, id) => {
    const { fake, clipboard } = setup()
    await expect(clipboard.historyItem(id)).rejects.toThrow('invalid history id')
    expect(fake.calls).toEqual([])
  })

  it('keeps Unicode, CRLF and edge whitespace', async () => {
    const { fake, clipboard } = setup()
    const text = ' café \u{1f600}\r\n\t '
    fake.results.push(reply('ok', b64(text)))
    expect(await clipboard.historyItem(GUID)).toEqual({ status: 'ok', text })
  })

  it('returns empty text for an empty item', async () => {
    const { fake, clipboard } = setup()
    fake.results.push(reply('ok'))
    expect(await clipboard.historyItem(GUID)).toEqual({ status: 'ok', text: '' })
  })

  it.each(['gone', 'not_text', 'large'] as const)('reports %s', async (status) => {
    const { fake, clipboard } = setup()
    fake.results.push(reply(status))
    expect(await clipboard.historyItem(GUID)).toEqual({ status })
  })

  it.each(['off', 'unsupported'])(
    'treats history that is %s as an item that is gone',
    async (state) => {
      const { fake, clipboard } = setup()
      fake.results.push(reply(state))
      expect(await clipboard.historyItem(GUID)).toEqual({ status: 'gone' })
    },
  )

  it.each([[''], ['nonsense'], ['ok\n!!!'], [`ok\n${b64('a')}\nextra`]])(
    'refuses unexpected output %j',
    async (stdout) => {
      const { fake, clipboard } = setup()
      fake.results.push({ code: 0, stdout, stderr: '' })
      await expect(clipboard.historyItem(GUID)).rejects.toThrow('unexpected history output')
    },
  )

  it('fails when PowerShell exits with an error', async () => {
    const { fake, clipboard } = setup()
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(clipboard.historyItem(GUID)).rejects.toThrow('clipboard history failed')
  })
})
