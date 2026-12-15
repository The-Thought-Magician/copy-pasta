import type { Run } from './run.ts'

export const POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
const ARGS = ['-NoProfile', '-NonInteractive', '-Sta', '-Command', '-']
const TIMEOUT_MS = 20_000

const HEADER = ["$ErrorActionPreference = 'Stop'", 'Add-Type -AssemblyName System.Windows.Forms']

const GET_SCRIPT = [
  ...HEADER,
  "$secret = if ([System.Windows.Forms.Clipboard]::ContainsData('ExcludeClipboardContentFromMonitorProcessing')) { 1 } else { 0 }",
  "$text = ''",
  'if ([System.Windows.Forms.Clipboard]::ContainsText()) { $text = [System.Windows.Forms.Clipboard]::GetText() }',
  'Write-Output $secret',
  'Write-Output ([Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($text)))',
  '',
].join('\n')

const DWORD_ZERO = '([System.IO.MemoryStream]::new([byte[]]@(0,0,0,0)))'

function setScript(text: string, secret: boolean): string {
  if (text === '') return [...HEADER, '[System.Windows.Forms.Clipboard]::Clear()', ''].join('\n')
  const encoded = Buffer.from(text, 'utf8').toString('base64')
  return [
    ...HEADER,
    `$text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))`,
    '$data = New-Object System.Windows.Forms.DataObject',
    '$data.SetText($text, [System.Windows.Forms.TextDataFormat]::UnicodeText)',
    ...(secret
      ? [
          "$data.SetData('ExcludeClipboardContentFromMonitorProcessing', ([System.IO.MemoryStream]::new([byte[]]@(1,0,0,0))))",
          `$data.SetData('CanIncludeInClipboardHistory', ${DWORD_ZERO})`,
          `$data.SetData('CanUploadToCloudClipboard', ${DWORD_ZERO})`,
        ]
      : []),
    '[System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 5, 100)',
    '',
  ].join('\n')
}

export type Clipboard = {
  get(): Promise<{ text: string; secret: boolean }>
  set(text: string, secret: boolean): Promise<void>
}

export function createClipboard(run: Run): Clipboard {
  const powershell = (script: string) =>
    run(POWERSHELL, ARGS, { input: script, cwd: '/mnt/c', timeoutMs: TIMEOUT_MS })

  return {
    async get() {
      const result = await powershell(GET_SCRIPT)
      if (result.code !== 0) throw new Error('clipboard read failed')
      const [flag, body = '', ...extra] = result.stdout.trimEnd().split(/\r?\n/)
      if ((flag !== '0' && flag !== '1') || extra.length > 0 || !/^[A-Za-z0-9+/=]*$/.test(body)) {
        throw new Error('unexpected clipboard output')
      }
      return { text: Buffer.from(body, 'base64').toString('utf8'), secret: flag === '1' }
    },
    async set(text, secret) {
      const result = await powershell(setScript(text, secret))
      if (result.code !== 0) throw new Error('clipboard write failed')
    },
  }
}
