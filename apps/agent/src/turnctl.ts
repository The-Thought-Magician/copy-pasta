import { createHash } from 'node:crypto'
import { POWERSHELL } from './clipboard.ts'
import {
  ARGS,
  DECLINED,
  ELEVATED_MS,
  elevatedScript,
  launchScript,
  QUICK_MS,
  SC,
  STAGE,
  WIPE,
} from './helperctl.ts'
import type { Run } from './run.ts'
import {
  clearTurnFiles,
  ensureTurnSecret,
  loadTurn,
  readDdnsPassword,
  readTurnSecret,
  saveTurn,
  splitName,
  storeDdnsPassword,
} from './turnstore.ts'

// `copypasta turn install | uninstall | status | test | secret | ddns set`. See docs/setup.md, "Optional: your own
// TURN server at home". The server is a Windows service (apps/turn); everything that needs administrator rights runs
// in one elevated PowerShell window, started like the helper's, with the script as -EncodedCommand.
export type TurnRequest =
  | {
      action: 'install'
      name: string
      relayPorts?: string | undefined
      domain?: string | undefined
    }
  | { action: 'uninstall' }
  | { action: 'status' }
  | { action: 'test' }
  | { action: 'secret'; print: boolean }
  | { action: 'ddns-set'; ipService?: string | undefined }
export type TurnOutcome = { ok: boolean; text: string; raw?: boolean }

export const TURN_EXE = '/mnt/c/Program Files/copy-pasta-turn/copypasta-turn.exe'
export const DEFAULT_RELAY_PORTS = '40000-40039'
const SERVICE = 'copypasta-turn'
const RULES = 'copy-pasta TURN'
const TEST_MS = 90_000
const MAX_RELAY_PORTS = 1000
const DDNS_PASSWORD = /^[A-Za-z0-9]{8,128}$/

export const NOTICE = [
  'This installs a TURN server on the laptop and opens these ports in the Windows firewall, for the program only:',
  '3478 UDP and TCP, 443 TCP, and the relay ports (UDP). Forward the same ports on your router by hand.',
  'The server relays only to public addresses, never to your home network. See SECURITY.md.',
].join('\n')

export function checkRelayPorts(text: string): string {
  const [min, max] = text.split('-').map(Number) as [number, number]
  if (
    !/^\d{4,5}-\d{4,5}$/.test(text) ||
    min < 1024 ||
    max > 65535 ||
    max < min ||
    max - min >= MAX_RELAY_PORTS ||
    (min <= 3478 && max >= 3478)
  ) {
    throw new Error(
      '--relay-ports must look like 40000-40039: ports from 1024 up, at most 1000 of them, not including 3478',
    )
  }
  return text
}

// A user can make C:\ProgramData\copy-pasta-turn before we do and would own it for good, so: a link there is
// removed (the link only), the folder is made with its locked access list, and it is refused unless SYSTEM or the
// administrators own it. Only the service itself, by its own service id and not as LocalService in general, may write
// there: the certificate cache and the log live in it, the secret is read-only to it.
const DATA_FOLDER = [
  "$data = Join-Path $env:ProgramData 'copy-pasta-turn'",
  'if ([IO.Directory]::Exists($data) -and (([IO.File]::GetAttributes($data) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { [IO.Directory]::Delete($data) }',
  '$folder = New-Object Security.AccessControl.DirectorySecurity',
  '$folder.SetAccessRuleProtection($true, $false)',
  "foreach ($who in 'S-1-5-18', 'S-1-5-32-544') { $folder.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $who), 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))) }",
  "$folder.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $svc), 'Modify', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))",
  '[void][IO.Directory]::CreateDirectory($data, $folder)',
  '$owner = [IO.Directory]::GetAccessControl($data).GetOwner([Security.Principal.SecurityIdentifier]).Value',
  "if ($owner -ne 'S-1-5-18' -and $owner -ne 'S-1-5-32-544') { throw 'The folder C:\\ProgramData\\copy-pasta-turn already exists and belongs to someone else. Delete it as an administrator, then run this again. Nothing was changed.' }",
  '[IO.Directory]::SetAccessControl($data, $folder)',
]

// A new file each time, with its access list given at creation, so no older file or link is ever written through.
const PUT_SECRET =
  'function Put($path, $content) { [IO.File]::Delete($path); $lock = New-Object Security.AccessControl.FileSecurity; $lock.SetAccessRuleProtection($true, $false); ' +
  "foreach ($rule in @(@('S-1-5-18', 'FullControl'), @('S-1-5-32-544', 'FullControl'), @($svc, 'Read'))) { $lock.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $rule[0]), $rule[1], 'Allow'))) }; " +
  '$stream = New-Object IO.FileStream($path, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $lock); ' +
  'try { $stream.Write($content, 0, $content.Length) } finally { $stream.Dispose() } }'

const STOP_SERVICE = [
  `$old = Get-Service -Name ${SERVICE} -ErrorAction SilentlyContinue`,
  `if ($old -and $old.Status -ne 'Stopped') { Stop-Service -Name ${SERVICE} -Force; $old.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(20)) }`,
]

export function installScript(): string {
  return elevatedScript(
    [
      "if ($name -notmatch '^[a-z0-9.-]{4,253}$' -or $ports -notmatch '^[0-9]{4,5}-[0-9]{4,5}$') { throw 'The name or the ports are not valid.' }",
      "function Sha($bytes) { [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '').ToLower() }",
      "$exeBytes = [IO.File]::ReadAllBytes((Join-Path $stage 'copypasta-turn.exe'))",
      "$secretBytes = [IO.File]::ReadAllBytes((Join-Path $stage 'secret'))",
      "if ((Sha $exeBytes) -ne $exeHash -or (Sha $secretBytes) -ne $secretHash) { throw 'The staged files changed while they waited. Nothing was installed.' }",
      "$dir = Join-Path $env:ProgramFiles 'copy-pasta-turn'",
      '[void](New-Item -ItemType Directory -Force -Path $dir)',
      "$built = Join-Path $dir 'copypasta-turn.new'",
      '[IO.File]::WriteAllBytes($built, $exeBytes)',
      "if ((& $built self-test) -notlike 'self-test ok*') { throw 'The new server failed its self-test. Nothing was changed.' }",
      ...STOP_SERVICE,
      "$exe = Join-Path $dir 'copypasta-turn.exe'",
      'Move-Item -Force -Path $built -Destination $exe',
      "$data = Join-Path $env:ProgramData 'copy-pasta-turn'",
      `$command = '"' + $exe + '" service --data "' + $data + '" --name ' + $name + ' --relay-ports ' + $ports`,
      `if ($old) { [void](Invoke-CimMethod -InputObject (Get-CimInstance Win32_Service -Filter "Name='${SERVICE}'") -MethodName Change -Arguments @{ PathName = $command }) } else { [void](New-Service -Name ${SERVICE} -BinaryPathName $command -DisplayName 'copy-pasta TURN server' -Description 'A TURN server for the direct link between a paired phone and this laptop.' -StartupType Automatic) }`,
      'function SvcCtl { sc.exe @args | Out-Null; if ($LASTEXITCODE -ne 0) { throw "sc.exe $($args[0]) failed." } }',
      // The function is not called Sc: that is an alias of Set-Content, and aliases win over functions.
      // Not SYSTEM: LocalService has no network identity and few rights. Its own service id, not the shared account,
      // gets the data folder; the only privilege kept is the one every process has.
      `SvcCtl config ${SERVICE} obj= 'NT AUTHORITY\\LocalService'`,
      `SvcCtl sidtype ${SERVICE} unrestricted`,
      `SvcCtl privs ${SERVICE} SeChangeNotifyPrivilege`,
      `SvcCtl failure ${SERVICE} reset= 86400 actions= restart/60000/restart/60000/restart/300000`,
      `$shown = (sc.exe showsid ${SERVICE}) -join "\`n"`,
      "if ($shown -notmatch '(S-1-5-80(?:-[0-9]+){5})') { throw 'Could not read the service id.' }",
      '$svc = $Matches[1]',
      ...DATA_FOLDER,
      PUT_SECRET,
      "Put (Join-Path $data 'secret') $secretBytes",
      // Inbound rules for this program only. Private and Public both: Windows files a home network under Public as
      // often as under Private, and a rule for Private alone would then do nothing. Domain networks are left out.
      `Remove-NetFirewallRule -DisplayName '${RULES}*' -ErrorAction SilentlyContinue`,
      `function Allow($label, $protocol, $port) { [void](New-NetFirewallRule -DisplayName ('${RULES} ' + $label) -Direction Inbound -Action Allow -Protocol $protocol -LocalPort $port -Program $exe -Profile Private,Public) }`,
      "Allow 'UDP 3478' UDP 3478",
      "Allow 'TCP 3478' TCP 3478",
      "Allow 'TCP 443' TCP 443",
      "Allow 'relay UDP' UDP $ports",
      `Start-Service -Name ${SERVICE}`,
    ],
    'The TURN server is installed and running.',
  )
}

export function uninstallScript(): string {
  return elevatedScript(
    [
      ...STOP_SERVICE,
      `if ($old) { sc.exe delete ${SERVICE} | Out-Null }`,
      `Remove-NetFirewallRule -DisplayName '${RULES}*' -ErrorAction SilentlyContinue`,
      WIPE,
      "Wipe (Join-Path $env:ProgramFiles 'copy-pasta-turn')",
      "Wipe (Join-Path $env:ProgramData 'copy-pasta-turn')",
    ],
    'The TURN server, its firewall rules and its files are removed.',
  )
}

function stageScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$stage = Join-Path $env:TEMP ('copypasta-turn-' + [guid]::NewGuid().ToString('N'))",
    '[void](New-Item -ItemType Directory -Path $stage)',
    '[Console]::Out.WriteLine($stage)',
    '',
  ].join('\n')
}

const rulesScript = [
  `$count = (Get-NetFirewallRule -DisplayName '${RULES}*' -ErrorAction SilentlyContinue | Measure-Object).Count`,
  '[Console]::Out.WriteLine($count)',
  '',
].join('\n')

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

type CtlDeps = {
  run: Run
  /** The folder with config.json, usually ~/.config/copy-pasta. */
  dir: string
  /** The built server program, apps/turn/dist/copypasta-turn.exe. */
  readExe(): Promise<Buffer>
  exists(path: string): boolean
  writeFile(path: string, bytes: Buffer): Promise<void>
  stdoutIsTty: boolean
  stdinIsTty: boolean
  write(text: string): void
  readHidden(): Promise<string | undefined>
  readStdin(): Promise<string>
  /** The hardware address of the default gateway; see gateway.ts. */
  readGateway(): Promise<string | undefined>
}

export function createTurnCtl(deps: CtlDeps) {
  const { run, dir } = deps
  const powershell = (input: string, timeoutMs: number) =>
    run(POWERSHELL, ARGS, { input, cwd: '/mnt/c', timeoutMs })

  async function elevate(script: string, header: string): Promise<boolean> {
    const result = await powershell(launchScript(script, header), ELEVATED_MS)
    if (result.code === DECLINED)
      throw new Error('The Windows prompt was cancelled. Nothing changed.')
    return result.code === 0
  }

  const problem = (): TurnOutcome => ({
    ok: false,
    text: 'The administrator window reported a problem. Read it, fix it and run the command again.',
  })

  async function install(
    request: Extract<TurnRequest, { action: 'install' }>,
  ): Promise<TurnOutcome> {
    const { name, host, domain } = splitName(request.name, request.domain)
    const relayPorts = checkRelayPorts(request.relayPorts ?? DEFAULT_RELAY_PORTS)
    const exe = await deps.readExe()
    const secret = await ensureTurnSecret(dir)
    const made = await powershell(stageScript(), QUICK_MS)
    const stage = made.stdout.trim()
    if (made.code !== 0 || !STAGE.test(stage)) {
      throw new Error('Could not prepare the install files in the Windows temp folder.')
    }
    try {
      const converted = await run('/usr/bin/wslpath', ['-u', stage], { timeoutMs: QUICK_MS })
      const linux = converted.stdout.trim()
      if (converted.code !== 0 || !linux.startsWith('/mnt/')) {
        throw new Error('Could not prepare the install files in the Windows temp folder.')
      }
      const secretBytes = Buffer.from(secret)
      await deps.writeFile(`${linux}/copypasta-turn.exe`, exe)
      await deps.writeFile(`${linux}/secret`, secretBytes)
      const header =
        `$stage = '${stage}'; $exeHash = '${sha256(exe)}'; $secretHash = '${sha256(secretBytes)}'; ` +
        `$name = '${name}'; $ports = '${relayPorts}'\n`
      if (!(await elevate(installScript(), header))) return problem()
      await saveTurn(dir, { ...(await loadTurn(dir)), name, host, domain, relayPorts })
      return {
        ok: true,
        text: [
          `The TURN server is installed for ${name}.`,
          'Next: forward the ports on your router, enable dynamic DNS (copypasta turn ddns set), give Vercel',
          'the secret (copypasta turn secret), then check it with copypasta turn test.',
        ].join('\n'),
      }
    } finally {
      await powershell(
        `Remove-Item -LiteralPath '${stage}' -Recurse -Force -ErrorAction SilentlyContinue\n`,
        QUICK_MS,
      ).catch(() => undefined)
    }
  }

  async function uninstall(): Promise<TurnOutcome> {
    if (!(await elevate(uninstallScript(), ''))) return problem()
    await clearTurnFiles(dir)
    return {
      ok: true,
      text: 'The TURN server is removed, with its secret and dynamic DNS password here. Remove TURN_URLS and TURN_SECRET from Vercel if you no longer want them.',
    }
  }

  async function status(): Promise<TurnOutcome> {
    const settings = await loadTurn(dir)
    const query = await run(SC, ['query', SERVICE], { cwd: '/mnt/c', timeoutMs: QUICK_MS })
    const state = /STATE\s*:\s*\d+\s+(\w+)/.exec(query.stdout)?.[1]
    const rules = await powershell(rulesScript, QUICK_MS)
    const count = /^\d+$/.test(rules.stdout.trim()) ? rules.stdout.trim() : 'unknown'
    return {
      ok: true,
      text: [
        `installed: ${deps.exists(TURN_EXE) ? 'yes' : 'no'}`,
        `service: ${state === 'RUNNING' ? 'running' : state ? 'stopped' : 'not found'}`,
        `firewall rules: ${count} (4 expected)`,
        `name: ${settings?.name ?? 'not set'}`,
        `relay ports: ${settings?.relayPorts ?? 'not set'}`,
        `secret: ${(await readTurnSecret(dir)) === undefined ? 'not made' : 'stored here (copypasta turn secret)'}`,
        `dynamic DNS password: ${(await readDdnsPassword(dir)) === undefined ? 'not set' : 'stored'}`,
      ].join('\n'),
    }
  }

  async function test(): Promise<TurnOutcome> {
    const settings = await loadTurn(dir)
    const secret = await readTurnSecret(dir)
    if (!deps.exists(TURN_EXE) || settings === undefined || secret === undefined) {
      return { ok: false, text: 'The TURN server is not installed. Run: copypasta turn install' }
    }
    // The program runs on Windows, as you, against the public name: the same way into the network that a phone has,
    // apart from the router's own handling of traffic that comes from inside.
    const result = await run(TURN_EXE, ['test', '--name', settings.name, '--secret-stdin'], {
      input: `${secret}\n`,
      cwd: '/mnt/c',
      timeoutMs: TEST_MS,
    }).catch(() => undefined)
    if (result === undefined) {
      return { ok: false, text: 'The check did not finish in time. Is the server running?' }
    }
    const lines = result.stdout.trimEnd()
    if (result.code === 0) return { ok: true, text: lines }
    return {
      ok: false,
      text: [
        lines || result.stderr.trim(),
        '',
        'Steps that fail from here can still work from outside: some routers do not loop traffic for their own',
        'public address back into the home network. See docs/setup.md, "Optional: your own TURN server at home".',
      ].join('\n'),
    }
  }

  async function secret(print: boolean): Promise<TurnOutcome> {
    const value = await readTurnSecret(dir)
    if (value === undefined) {
      return { ok: false, text: 'There is no TURN secret yet. Run: copypasta turn install' }
    }
    if (print) {
      if (deps.stdoutIsTty) {
        throw new Error(
          'not printing the secret to a terminal; pipe it, for example: copypasta turn secret --print-for-vercel | vercel env add TURN_SECRET production --sensitive',
        )
      }
      return { ok: true, text: value, raw: true }
    }
    const name = (await loadTurn(dir))?.name ?? 'turn.example.com'
    return {
      ok: true,
      text: [
        'The TURN secret is stored here, readable only by you. To give it to the relay, pipe it:',
        '  copypasta turn secret --print-for-vercel | vercel env add TURN_SECRET production --sensitive',
        'Then tell the relay where the server is, as a comma-separated list:',
        `  echo 'turn:${name}:3478?transport=udp,turn:${name}:3478?transport=tcp,turns:${name}:443?transport=tcp' | vercel env add TURN_URLS production`,
        'Deploy again so that the relay reads them.',
      ].join('\n'),
    }
  }

  async function ddnsSet(
    request: Extract<TurnRequest, { action: 'ddns-set' }>,
  ): Promise<TurnOutcome> {
    const settings = await loadTurn(dir)
    if (settings === undefined) {
      return {
        ok: false,
        text: 'Install the TURN server first: copypasta turn install --name <host>',
      }
    }
    if (request.ipService !== undefined) {
      let secure = false
      try {
        secure = new URL(request.ipService).protocol === 'https:'
      } catch {}
      if (!secure) throw new Error('--ip-service must be an https address')
    }
    // The name will follow this network only: the router found now is the home one.
    const homeGateway = await deps.readGateway()
    if (homeGateway === undefined) {
      throw new Error(
        'could not tell which network this is; run this at home, connected to your router',
      )
    }
    let password: string | undefined
    if (deps.stdinIsTty) {
      deps.write('Namecheap Dynamic DNS password (not shown as you type): ')
      password = (await deps.readHidden())?.trim()
    } else {
      password = (await deps.readStdin()).split('\n')[0]?.trim()
    }
    if (password === undefined) throw new Error('cancelled')
    if (!DDNS_PASSWORD.test(password)) {
      throw new Error(
        'that does not look like a Namecheap Dynamic DNS password (letters and digits only)',
      )
    }
    await storeDdnsPassword(dir, password)
    await saveTurn(dir, {
      ...settings,
      homeGateway,
      ...(request.ipService === undefined ? {} : { ipService: request.ipService }),
    })
    return {
      ok: true,
      text: `Stored. The agent now checks your public address every 5 minutes and updates ${settings.host}.${settings.domain} when it changes, but only while this laptop is on this network (your router is recorded as home; run this again at home if you replace it). Restart the agent for this to start.`,
    }
  }

  return {
    async perform(request: TurnRequest): Promise<TurnOutcome> {
      switch (request.action) {
        case 'install':
          return install(request)
        case 'uninstall':
          return uninstall()
        case 'status':
          return status()
        case 'test':
          return test()
        case 'secret':
          return secret(request.print)
        case 'ddns-set':
          return ddnsSet(request)
      }
    },
  }
}
