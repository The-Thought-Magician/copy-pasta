import { historyIdSchema, MAX_HISTORY, MAX_PREVIEW, MAX_TEXT } from '@copy-pasta/protocol'
import { guarded } from './pwsh.ts'
import type { Run } from './run.ts'

export const POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
const ARGS = ['-NoProfile', '-NonInteractive', '-Sta', '-Command', '-']
const TIMEOUT_MS = 20_000

const HEADER = ['Add-Type -AssemblyName System.Windows.Forms']

const GET_SCRIPT = guarded([
  ...HEADER,
  "$secret = if ([System.Windows.Forms.Clipboard]::ContainsData('ExcludeClipboardContentFromMonitorProcessing')) { 1 } else { 0 }",
  "$text = ''",
  'if ([System.Windows.Forms.Clipboard]::ContainsText()) { $text = [System.Windows.Forms.Clipboard]::GetText() }',
  'Write-Output $secret',
  'Write-Output ([Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($text)))',
])

const DWORD_ZERO = '([System.IO.MemoryStream]::new([byte[]]@(0,0,0,0)))'

function setScript(text: string, secret: boolean): string {
  if (text === '') return guarded([...HEADER, '[System.Windows.Forms.Clipboard]::Clear()'])
  const encoded = Buffer.from(text, 'utf8').toString('base64')
  return guarded([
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
  ])
}

const WINRT = 'ContentType=WindowsRuntime'
const TRANSFER = 'Windows.ApplicationModel.DataTransfer'
// Every wait in the history scripts draws on one budget, so a stuck call ends well before the phone gives up at 15 s.
const HISTORY_BUDGET_MS = 10_000

const HISTORY_HEAD = [
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '$sw = [System.Diagnostics.Stopwatch]::StartNew()',
  "$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1",
  `function Wait-Op($op, $type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $left = [int][Math]::Max(1, ${HISTORY_BUDGET_MS} - $sw.ElapsedMilliseconds); if (-not $task.Wait($left)) { throw 'timeout' }; $task.Result }`,
  `$clip = try { [${TRANSFER}.Clipboard, ${TRANSFER}, ${WINRT}] } catch { $null }`,
  `$fmt = [${TRANSFER}.StandardDataFormats, ${TRANSFER}, ${WINRT}]`,
]

const LOAD_ITEMS = `$res = Wait-Op ($clip::GetHistoryItemsAsync()) ([${TRANSFER}.ClipboardHistoryItemsResult, ${TRANSFER}, ${WINRT}]); if ($res.Status.ToString() -ne 'Success') { throw 'history' }`
const BASE64 = '[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($text))'

function whenAvailable(body: string): string {
  return `if ($null -eq $clip) { Write-Output 'unsupported' } elseif (-not $clip::IsHistoryEnabled()) { Write-Output 'off' } else { ${body} }`
}

const LIST_SCRIPT = guarded([
  ...HISTORY_HEAD,
  whenAvailable(
    `${LOAD_ITEMS}; Write-Output 'ok'; foreach ($item in $res.Items) { $kind = 'other'; $text = ''; try { $c = $item.Content; if ($c.Contains($fmt::Text)) { $text = [string](Wait-Op ($c.GetTextAsync()) ([string])); $kind = 'text' } elseif ($c.Contains($fmt::Bitmap)) { $kind = 'image' } } catch { $kind = 'other'; $text = '' }; $text = $text.Substring(0, [Math]::Min(${MAX_PREVIEW + 1}, $text.Length)); Write-Output ('{0} {1} {2} {3}' -f $item.Id, $kind, $item.Timestamp.ToUnixTimeMilliseconds(), ${BASE64}) }`,
  ),
])

function itemScript(id: string): string {
  return guarded([
    ...HISTORY_HEAD,
    whenAvailable(
      `${LOAD_ITEMS}; $found = $res.Items | Where-Object { $_.Id -eq '${id}' } | Select-Object -First 1; if ($null -eq $found) { Write-Output 'gone' } elseif (-not $found.Content.Contains($fmt::Text)) { Write-Output 'not_text' } else { $text = [string](Wait-Op ($found.Content.GetTextAsync()) ([string])); if ([System.Text.Encoding]::UTF8.GetByteCount($text) -gt ${MAX_TEXT}) { Write-Output 'large' } else { Write-Output 'ok'; Write-Output (${BASE64}) } }`,
    ),
  ])
}

export type HistoryItem = {
  id: string
  kind: 'text' | 'image' | 'other'
  at: number
  preview: string
  cut: boolean
}
export type History = { state: 'available' | 'off' | 'unsupported'; items: HistoryItem[] }
export type HistoryText =
  { status: 'ok'; text: string } | { status: 'gone' } | { status: 'not_text' } | { status: 'large' }

export type Clipboard = {
  get(): Promise<{ text: string; secret: boolean }>
  set(text: string, secret: boolean): Promise<void>
  history(): Promise<History>
  historyItem(id: string): Promise<HistoryText>
}

const ITEM_LINE = /^(\{[0-9A-F-]{36}\}) (text|image|other) (\d{1,16}) ?([A-Za-z0-9+/=]*)$/

function previewOf(body: string): Pick<HistoryItem, 'preview' | 'cut'> {
  const text = Buffer.from(body, 'base64').toString('utf8')
  let preview = text.slice(0, MAX_PREVIEW)
  if (/[\ud800-\udbff]$/.test(preview)) preview = preview.slice(0, -1)
  return { preview, cut: text.length > preview.length }
}

function parseItem(line: string): HistoryItem | undefined {
  const match = ITEM_LINE.exec(line)
  if (!match || !historyIdSchema.safeParse(match[1]).success) return undefined
  const [, id = '', kind = '', at = '', body = ''] = match
  const shown = kind === 'text' ? previewOf(body) : { preview: '', cut: false }
  return { id, kind: kind as HistoryItem['kind'], at: Number(at), ...shown }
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
    async history() {
      const result = await powershell(LIST_SCRIPT)
      if (result.code !== 0) throw new Error('clipboard history failed')
      const [state, ...lines] = result.stdout.split(/\r?\n/).filter((line) => line !== '')
      if (state === 'off' || state === 'unsupported') return { state, items: [] }
      if (state !== 'ok') throw new Error('unexpected history output')
      const items = lines.flatMap((line) => parseItem(line) ?? [])
      return { state: 'available', items: items.slice(0, MAX_HISTORY) }
    },
    async historyItem(id) {
      if (!historyIdSchema.safeParse(id).success) throw new Error('invalid history id')
      const result = await powershell(itemScript(id))
      if (result.code !== 0) throw new Error('clipboard history failed')
      const [state, body = '', ...extra] = result.stdout
        .split(/\r?\n/)
        .filter((line) => line !== '')
      if (state === 'ok' && extra.length === 0 && /^[A-Za-z0-9+/=]*$/.test(body)) {
        return { status: 'ok', text: Buffer.from(body, 'base64').toString('utf8') }
      }
      if (state === 'gone' || state === 'not_text' || state === 'large') return { status: state }
      if (state === 'off' || state === 'unsupported') return { status: 'gone' }
      throw new Error('unexpected history output')
    },
  }
}
