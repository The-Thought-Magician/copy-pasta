import { createHash } from 'node:crypto'
import { POWERSHELL } from './clipboard.ts'
import { createHelper, HELPER_EXE } from './helper.ts'
import type { Run } from './run.ts'

// `copypasta helper install | uninstall | status | set-pin | clear-pin`. See docs/setup.md, "Windows helper (optional)".
// Everything that needs administrator rights runs in one elevated PowerShell window, started with
// `Start-Process -Verb RunAs`: one UAC prompt each. The script goes in as -EncodedCommand, so no file that
// a program of the user could change sits between the prompt and the administrator.
export const HELPER_ACTIONS = ['install', 'uninstall', 'status', 'set-pin', 'clear-pin'] as const
export type HelperAction = (typeof HELPER_ACTIONS)[number]
export type HelperOutcome = { ok: boolean; text: string }

export const SC = '/mnt/c/Windows/System32/sc.exe'
const SERVICE = 'copypasta-helper'
export const ARGS = ['-NoProfile', '-NonInteractive', '-Command', '-']
export const QUICK_MS = 30_000
// The person has to answer the UAC prompt and, for set-pin, type.
export const ELEVATED_MS = 10 * 60_000
export const DECLINED = 3
const SID = /^S-1-[0-9-]{1,180}$/
export const STAGE = /^[A-Za-z]:\\[^'"`$\r\n]{1,200}$/

export const WARNING = [
  'With the helper installed, any program that runs as your Windows user can ask it to click "Yes" on a',
  'User Account Control prompt or to unlock the screen. UAC no longer protects you from programs you run,',
  'and a paired, unlocked phone can do anything an administrator can. See SECURITY.md.',
].join('\n')

// Shared by the install script and the PIN script. A user can make C:\ProgramData\copy-pasta before we do and
// would own it for good, so: a link there is removed (the link only), the folder is made with its locked ACL, and
// it is refused unless SYSTEM or the administrators own it. Only then is the ACL applied again.
const DATA_FOLDER = [
  "$data = Join-Path $env:ProgramData 'copy-pasta'",
  'if ([IO.Directory]::Exists($data) -and (([IO.File]::GetAttributes($data) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { [IO.Directory]::Delete($data) }',
  '$folder = New-Object Security.AccessControl.DirectorySecurity',
  '$folder.SetAccessRuleProtection($true, $false)',
  "foreach ($who in 'S-1-5-18', 'S-1-5-32-544') { $folder.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $who), 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))) }",
  '[void][IO.Directory]::CreateDirectory($data, $folder)',
  '$owner = [IO.Directory]::GetAccessControl($data).GetOwner([Security.Principal.SecurityIdentifier]).Value',
  "if ($owner -ne 'S-1-5-18' -and $owner -ne 'S-1-5-32-544') { throw 'The folder C:\\ProgramData\\copy-pasta already exists and belongs to someone else. Delete it as an administrator, then run this again. Nothing was changed.' }",
  '[IO.Directory]::SetAccessControl($data, $folder)',
]

// Removes a folder without ever following a link: a link is removed itself, never what it points to.
export const WIPE =
  'function Wipe($path) { if (-not [IO.Directory]::Exists($path)) { return }; if (([IO.File]::GetAttributes($path) -band 0x400) -ne 0) { [IO.Directory]::Delete($path); return }; ' +
  'foreach ($entry in [IO.Directory]::GetFileSystemEntries($path)) { $kind = [IO.File]::GetAttributes($entry); $isDir = ($kind -band 0x10) -ne 0; $isLink = ($kind -band 0x400) -ne 0; ' +
  'if ($isDir -and -not $isLink) { Wipe $entry } elseif ($isDir) { [IO.Directory]::Delete($entry) } else { [IO.File]::Delete($entry) } }; [IO.Directory]::Delete($path) }'

// The elevated scripts report in plain words in their own window, and wait so that the person can read it.
export function elevatedScript(steps: readonly string[], done: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$code = 0',
    `try { ${steps.join('; ')}; Write-Host ${JSON.stringify(done)} } catch { Write-Host $_.Exception.Message -ForegroundColor Red; $code = 1 }`,
    "[void](Read-Host 'Press Enter to close this window')",
    'exit $code',
  ].join('\n')
}

const POWER_READ =
  'function AcSeconds($name) { $text = (powercfg /query SCHEME_CURRENT SUB_SLEEP $name) -join "`n"; ' +
  "if ($text -match 'Current AC Power Setting Index:\\s*0x([0-9a-fA-F]+)') { [Convert]::ToInt64($Matches[1], 16) } else { throw 'Could not read the power settings.' } }"

export function installScript(): string {
  return elevatedScript(
    [
      "$bytes = [IO.File]::ReadAllBytes((Join-Path $stage 'Helper.cs'))",
      "$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '').ToLower()",
      "if ($hash -ne $expected) { throw 'The helper source changed while it waited. Nothing was installed.' }",
      "if ($sid -notmatch '^S-1-[0-9-]+$') { throw 'The user id is not valid.' }",
      "$dir = Join-Path $env:ProgramFiles 'copy-pasta'",
      "$csc = Join-Path $env:windir 'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'",
      "if (-not (Test-Path $csc)) { throw 'The .NET Framework compiler was not found.' }",
      '[void](New-Item -ItemType Directory -Force -Path $dir)',
      "$source = Join-Path $dir 'CopyPastaHelper.cs'",
      '[IO.File]::WriteAllBytes($source, $bytes)',
      "$built = Join-Path $dir 'copypasta-helper.new'",
      '& $csc /nologo /target:exe /platform:x64 "/out:$built" /r:System.Drawing.dll /r:System.ServiceProcess.dll /r:System.Web.Extensions.dll /r:System.Security.dll $source | Out-Host',
      "if ($LASTEXITCODE -ne 0) { throw 'The compiler failed. Nothing was changed.' }",
      "if ((& $built --self-test) -notlike 'self-test ok*') { throw 'The new helper failed its self-test. Nothing was changed.' }",
      ...DATA_FOLDER,
      "$power = Join-Path $data 'power.json'",
      POWER_READ,
      "if (-not (Test-Path $power)) { ConvertTo-Json @{ standby = (AcSeconds 'STANDBYIDLE'); hibernate = (AcSeconds 'HIBERNATEIDLE') } | Set-Content -Path $power -Encoding ASCII }",
      `$old = Get-Service -Name ${SERVICE} -ErrorAction SilentlyContinue`,
      "if ($old -and $old.Status -ne 'Stopped') { Stop-Service -Name " +
        `${SERVICE} -Force; $old.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(20)) }`,
      "$exe = Join-Path $dir 'copypasta-helper.exe'",
      'Move-Item -Force -Path $built -Destination $exe',
      `$command = '"' + $exe + '" service --sid ' + $sid`,
      `if ($old) { [void](Invoke-CimMethod -InputObject (Get-CimInstance Win32_Service -Filter "Name='${SERVICE}'") -MethodName Change -Arguments @{ PathName = $command }) } else { [void](New-Service -Name ${SERVICE} -BinaryPathName $command -DisplayName 'copy-pasta helper' -Description 'Lets a paired phone see and control the secure desktop and unlock this laptop.' -StartupType Automatic) }`,
      `sc.exe failure ${SERVICE} reset= 86400 actions= restart/5000 | Out-Null`,
      `Start-Service -Name ${SERVICE}`,
      'powercfg /change standby-timeout-ac 0',
      'powercfg /change hibernate-timeout-ac 0',
    ],
    'The helper is installed and running. On mains power the laptop no longer sleeps or hibernates.',
  )
}

export function uninstallScript(): string {
  return elevatedScript(
    [
      `$old = Get-Service -Name ${SERVICE} -ErrorAction SilentlyContinue`,
      "if ($old) { if ($old.Status -ne 'Stopped') { Stop-Service -Name " +
        `${SERVICE} -Force; $old.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(20)) }; sc.exe delete ${SERVICE} | Out-Null }`,
      WIPE,
      "$dir = Join-Path $env:ProgramFiles 'copy-pasta'",
      'Wipe $dir',
      "$data = Join-Path $env:ProgramData 'copy-pasta'",
      "$power = Join-Path $data 'power.json'",
      "if (-not [IO.Directory]::Exists($data)) { $power = '' } else { $owner = [IO.Directory]::GetAccessControl($data).GetOwner([Security.Principal.SecurityIdentifier]).Value; if (([IO.File]::GetAttributes($data) -band 0x400) -ne 0 -or ($owner -ne 'S-1-5-18' -and $owner -ne 'S-1-5-32-544')) { Write-Host 'The data folder is not ours, so the saved power settings are not read.'; $power = '' } }",
      "if ($power -ne '' -and [IO.File]::Exists($power)) { $was = Get-Content -Raw -Path $power | ConvertFrom-Json; powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP STANDBYIDLE ([int64]$was.standby); powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP HIBERNATEIDLE ([int64]$was.hibernate); powercfg /setactive SCHEME_CURRENT }",
      'Wipe $data',
    ],
    'The helper, its PIN and its files are removed, and the power settings are back as they were.',
  )
}

export function setPinScript(): string {
  return elevatedScript(
    [
      "if (-not (Test-Path (Join-Path $env:ProgramFiles 'copy-pasta\\copypasta-helper.exe'))) { throw 'Install the helper first: copypasta helper install' }",
      'Add-Type -AssemblyName System.Security',
      "$one = Read-Host 'New PIN (hidden)' -AsSecureString",
      "$two = Read-Host 'The same PIN again' -AsSecureString",
      'function Plain($secret) { $text = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret); try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($text) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($text) } }',
      '$a = Plain $one; $b = Plain $two',
      "if ($a -ne $b) { throw 'The two entries differ. Nothing was stored.' }",
      "if ($a.Length -lt 4 -or $a.Length -gt 64) { throw 'The PIN must have 4 to 64 characters. Nothing was stored.' }",
      '$bytes = [Text.Encoding]::UTF8.GetBytes($a)',
      '$entropy = New-Object byte[] 32',
      '$random = New-Object Security.Cryptography.RNGCryptoServiceProvider; $random.GetBytes($entropy); $random.Dispose()',
      "$blob = [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, 'LocalMachine')",
      '[Array]::Clear($bytes, 0, $bytes.Length)',
      ...DATA_FOLDER,
      // A new file each time, with its ACL given at creation, so no older file or link is ever written through.
      'function Put($path, $content) { [IO.File]::Delete($path); $lock = New-Object Security.AccessControl.FileSecurity; $lock.SetAccessRuleProtection($true, $false); ' +
        "$lock.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier 'S-1-5-18'), 'FullControl', 'Allow'))); " +
        '$stream = New-Object IO.FileStream($path, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $lock); ' +
        'try { $stream.Write($content, 0, $content.Length) } finally { $stream.Dispose() } }',
      "Put (Join-Path $data 'pin.ent') $entropy",
      "Put (Join-Path $data 'pin.dat') $blob",
    ],
    'The PIN is stored, encrypted, where only SYSTEM can read it.',
  )
}

export function clearPinScript(): string {
  return elevatedScript(
    [
      "$data = Join-Path $env:ProgramData 'copy-pasta'",
      "foreach ($name in 'pin.dat', 'pin.ent') { [IO.File]::Delete((Join-Path $data $name)) }",
    ],
    'The PIN is deleted.',
  )
}

// The non-elevated script that asks for the administrator window and returns its exit code.
export function launchScript(elevated: string, header: string): string {
  const encoded = Buffer.from(header + elevated, 'utf16le').toString('base64')
  return [
    "$ErrorActionPreference = 'Stop'",
    `try { $p = Start-Process -FilePath "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Verb RunAs -Wait -PassThru -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}'; exit $p.ExitCode } catch { exit ${DECLINED} }`,
    '',
  ].join('\n')
}

function stageScript(source: Buffer): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$stage = Join-Path $env:TEMP ('copypasta-' + [guid]::NewGuid().ToString('N'))",
    '[void](New-Item -ItemType Directory -Path $stage)',
    `[IO.File]::WriteAllBytes((Join-Path $stage 'Helper.cs'), [Convert]::FromBase64String('${source.toString('base64')}'))`,
    '[Console]::Out.WriteLine([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)',
    '[Console]::Out.WriteLine($stage)',
    '',
  ].join('\n')
}

type CtlDeps = {
  run: Run
  readSource(): Promise<Buffer>
  exists(path: string): boolean
}

export function createHelperCtl({ run, readSource, exists }: CtlDeps) {
  const powershell = (input: string, timeoutMs: number) =>
    run(POWERSHELL, ARGS, { input, cwd: '/mnt/c', timeoutMs })

  async function elevate(script: string, header: string): Promise<boolean> {
    const result = await powershell(launchScript(script, header), ELEVATED_MS)
    if (result.code === DECLINED)
      throw new Error('The Windows prompt was cancelled. Nothing changed.')
    return result.code === 0
  }

  const finish = (ok: boolean, done: string): HelperOutcome => ({
    ok,
    text: ok
      ? done
      : 'The administrator window reported a problem. Read it, fix it and run the command again.',
  })

  async function install(): Promise<HelperOutcome> {
    const source = await readSource()
    const staged = await powershell(stageScript(source), QUICK_MS)
    const [sid = '', stage = ''] = staged.stdout.trim().split(/\r?\n/)
    if (staged.code !== 0 || !SID.test(sid) || !STAGE.test(stage)) {
      throw new Error('Could not prepare the install files in the Windows temp folder.')
    }
    const hash = createHash('sha256').update(source).digest('hex')
    const header = `$stage = '${stage}'; $sid = '${sid}'; $expected = '${hash}'\n`
    try {
      const ok = await elevate(installScript(), header)
      return finish(ok, 'The helper is installed. Next: copypasta helper set-pin')
    } finally {
      await powershell(
        `Remove-Item -LiteralPath '${stage}' -Recurse -Force -ErrorAction SilentlyContinue\n`,
        QUICK_MS,
      ).catch(() => undefined)
    }
  }

  async function status(): Promise<HelperOutcome> {
    const installed = exists(HELPER_EXE)
    const query = await run(SC, ['query', SERVICE], { cwd: '/mnt/c', timeoutMs: QUICK_MS })
    const state = /STATE\s*:\s*\d+\s+(\w+)/.exec(query.stdout)?.[1]
    const service = state === 'RUNNING' ? 'running' : state ? 'stopped' : 'not found'
    const pin = state === 'RUNNING' ? await createHelper(run).status() : undefined
    const stored = pin
      ? pin.pin
        ? 'stored'
        : 'not stored'
      : 'unknown (the service is not running)'
    return {
      ok: true,
      text: [
        `installed: ${installed ? 'yes' : 'no'}`,
        `service: ${service}`,
        `PIN: ${stored}`,
      ].join('\n'),
    }
  }

  return {
    async perform(action: HelperAction): Promise<HelperOutcome> {
      switch (action) {
        case 'install':
          return install()
        case 'uninstall':
          return finish(await elevate(uninstallScript(), ''), 'The helper is removed.')
        case 'set-pin':
          return finish(await elevate(setPinScript(), ''), 'The PIN is stored.')
        case 'clear-pin':
          return finish(await elevate(clearPinScript(), ''), 'The PIN is deleted.')
        case 'status':
          return status()
      }
    },
  }
}
