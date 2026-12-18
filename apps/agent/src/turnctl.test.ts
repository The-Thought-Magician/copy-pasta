import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { POWERSHELL } from './clipboard.ts'
import {
  checkRelayPorts,
  createTurnCtl,
  installScript,
  NOTICE,
  TURN_EXE,
  type TurnRequest,
  uninstallScript,
} from './turnctl.ts'
import {
  ensureTurnSecret,
  loadTurn,
  readDdnsPassword,
  saveTurn,
  storeDdnsPassword,
} from './turnstore.ts'

const EXE = Buffer.from('MZ fake server')
const STAGE = 'C:\\Users\\me\\AppData\\Local\\Temp\\copypasta-turn-0123'
const LINUX_STAGE = '/mnt/c/Users/me/AppData/Local/Temp/copypasta-turn-0123'
const ok = { code: 0, stdout: '', stderr: '' }
const staged = { code: 0, stdout: `${STAGE}\r\n`, stderr: '' }
const converted = { code: 0, stdout: `${LINUX_STAGE}\n`, stderr: '' }
const settings = {
  name: 'turn.example.com',
  host: 'turn',
  domain: 'example.com',
  relayPorts: '49160-49199',
}
const install: TurnRequest = { action: 'install', name: 'Turn.Example.com' }

const HOME = 'AA-BB-CC-00-11-22'

async function setup(
  options: {
    exists?: boolean
    tty?: boolean
    stdin?: string
    hidden?: string
    gateway?: string | undefined | null
  } = {},
) {
  const fake = new FakeRun()
  const dir = await scratchDir()
  const written: { path: string; bytes: Buffer }[] = []
  const typed: string[] = []
  const ctl = createTurnCtl({
    run: fake.run,
    dir,
    readExe: async () => EXE,
    exists: (path) => options.exists !== false && path === TURN_EXE,
    writeFile: async (path, bytes) => {
      written.push({ path, bytes })
    },
    stdoutIsTty: options.tty === true,
    stdinIsTty: options.hidden !== undefined,
    write: (text) => typed.push(text),
    readHidden: async () => options.hidden,
    readStdin: async () => options.stdin ?? '',
    readGateway: async () => (options.gateway === null ? undefined : (options.gateway ?? HOME)),
  })
  return { fake, ctl, dir, written, typed }
}

// The script that the elevated window runs, as it was sent on the command line.
function elevatedOf(input: string | undefined): string {
  const encoded = /'-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(input ?? '')?.[1] ?? ''
  return Buffer.from(encoded, 'base64').toString('utf16le')
}

describe('install', () => {
  it('stages the program and the secret, asks for one administrator window and cleans up', async () => {
    const { fake, ctl, dir, written } = await setup()
    fake.results.push(staged, converted, ok, ok)
    const outcome = await ctl.perform(install)
    expect(outcome.ok).toBe(true)
    expect(outcome.text).toContain('installed for turn.example.com')
    expect(fake.calls.map((call) => call.file)).toEqual([
      POWERSHELL,
      '/usr/bin/wslpath',
      POWERSHELL,
      POWERSHELL,
    ])
    expect(fake.calls[1]?.args).toEqual(['-u', STAGE])
    expect(fake.calls[2]?.options.input).toContain('-Verb RunAs')
    expect(fake.calls[3]?.options.input).toContain(`Remove-Item -LiteralPath '${STAGE}'`)
    expect(written.map((file) => file.path)).toEqual([
      `${LINUX_STAGE}/copypasta-turn.exe`,
      `${LINUX_STAGE}/secret`,
    ])
    expect(written[0]?.bytes).toEqual(EXE)
    expect(written[1]?.bytes.toString().trim()).toBe(await ensureTurnSecret(dir))
    expect(await loadTurn(dir)).toEqual(settings)
  })

  it('gives the administrator window only the stage folder, two hashes, the name and the ports', async () => {
    const { fake, ctl, written } = await setup()
    fake.results.push(staged, converted, ok, ok)
    await ctl.perform({ action: 'install', name: 'turn.example.com', relayPorts: '50000-50009' })
    const script = elevatedOf(fake.calls[2]?.options.input)
    const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
    expect(
      script.startsWith(
        `$stage = '${STAGE}'; $exeHash = '${sha(EXE)}'; $secretHash = '${sha(written[1]?.bytes ?? Buffer.alloc(0))}'; $name = 'turn.example.com'; $ports = '50000-50009'\n`,
      ),
    ).toBe(true)
    expect(script).toContain(installScript())
    expect(fake.calls[2]?.args).not.toContain(installScript())
  })

  it('keeps the secret out of every command line and script', async () => {
    const { fake, ctl, dir } = await setup()
    fake.results.push(staged, converted, ok, ok)
    await ctl.perform(install)
    const secret = await ensureTurnSecret(dir)
    for (const call of fake.calls) {
      expect(call.args.join(' ')).not.toContain(secret)
      expect(call.options.input ?? '').not.toContain(secret)
      expect(elevatedOf(call.options.input)).not.toContain(secret)
    }
  })

  it('checks both files against their hashes before it writes anything', () => {
    const script = installScript()
    expect(script.indexOf('(Sha $exeBytes) -ne $exeHash')).toBeGreaterThan(-1)
    expect(script.indexOf('-ne $secretHash')).toBeLessThan(script.indexOf('WriteAllBytes($built'))
    expect(script.indexOf('self-test')).toBeLessThan(script.indexOf('Move-Item'))
    expect(script.indexOf('Move-Item')).toBeLessThan(script.indexOf('New-Service'))
  })

  it('runs as LocalService with its own service id, not as SYSTEM, with the fewest privileges', () => {
    const script = installScript()
    expect(script).toContain("obj= 'NT AUTHORITY\\LocalService'")
    expect(script).toContain('sidtype copypasta-turn unrestricted')
    expect(script).toContain('privs copypasta-turn SeChangeNotifyPrivilege')
    expect(script).toContain('failure copypasta-turn')
    expect(script).not.toMatch(/function Sc /)
    expect(script).not.toContain('LocalSystem')
    expect(script.indexOf('SvcCtl sidtype')).toBeLessThan(script.indexOf('$svc = $Matches[1]'))
  })

  it('makes the data folder with owner and link checks, and the secret readable only by the service', () => {
    const script = installScript()
    expect(script).toContain("'S-1-5-18', 'S-1-5-32-544'")
    expect(script).toContain('SetAccessRuleProtection($true, $false)')
    expect(script).toContain('ReparsePoint')
    expect(script).toContain("if ($owner -ne 'S-1-5-18' -and $owner -ne 'S-1-5-32-544')")
    expect(script).toContain("@($svc, 'Read')")
    expect(script).toContain("'Modify'")
    expect(script).toContain('FileMode]::CreateNew')
    expect(script.indexOf("Put (Join-Path $data 'secret')")).toBeGreaterThan(
      script.indexOf('SetAccessControl($data, $folder)'),
    )
  })

  it('opens exactly the four firewall rules for the program, on Private and Public networks', () => {
    const script = installScript()
    expect(script).toContain('-Direction Inbound -Action Allow')
    expect(script).toContain('-Program $exe -Profile Private,Public')
    expect(script).not.toContain('Domain')
    for (const rule of [
      "Allow 'UDP 3478' UDP 3478",
      "Allow 'TCP 3478' TCP 3478",
      "Allow 'TCP 443' TCP 443",
      "Allow 'relay UDP' UDP $ports",
    ]) {
      expect(script).toContain(rule)
    }
    expect(script.match(/Allow '[^']+' (UDP|TCP) /g)).toHaveLength(4)
    expect(script.indexOf('Remove-NetFirewallRule')).toBeLessThan(
      script.indexOf("Allow 'UDP 3478'"),
    )
    expect(script.indexOf("Allow 'relay UDP'")).toBeLessThan(script.indexOf('Start-Service'))
  })

  it('refuses a bad name or ports before anything is staged', async () => {
    const { fake, ctl } = await setup()
    await expect(ctl.perform({ action: 'install', name: 'bad name.example.com' })).rejects.toThrow(
      'not a host name',
    )
    await expect(
      ctl.perform({ action: 'install', name: 'turn.example.com', relayPorts: '80-90' }),
    ).rejects.toThrow('--relay-ports')
    await expect(
      ctl.perform({ action: 'install', name: 'turn.example.com', domain: 'other.org' }),
    ).rejects.toThrow('--domain')
    expect(fake.calls).toHaveLength(0)
  })

  it('says to build the program when it is missing', async () => {
    const fake = new FakeRun()
    const dir = await scratchDir()
    const ctl = createTurnCtl({
      run: fake.run,
      dir,
      readExe: async () => {
        throw new Error('The TURN server program is not built. Run: pnpm turn:build')
      },
      exists: () => false,
      writeFile: async () => undefined,
      stdoutIsTty: false,
      stdinIsTty: false,
      write: () => undefined,
      readHidden: async () => undefined,
      readStdin: async () => '',
      readGateway: async () => HOME,
    })
    await expect(ctl.perform(install)).rejects.toThrow('pnpm turn:build')
    expect(fake.calls).toHaveLength(0)
  })

  it('stops with a plain message when the stage folder cannot be made', async () => {
    const { fake, ctl } = await setup()
    fake.results.push({ code: 1, stdout: '', stderr: 'x' })
    await expect(ctl.perform(install)).rejects.toThrow('Could not prepare')
    fake.results.push({ code: 0, stdout: "C:\\a'; calc\r\n", stderr: '' })
    await expect(ctl.perform(install)).rejects.toThrow('Could not prepare')
    expect(fake.calls).toHaveLength(2)
  })

  it('stops when the stage folder cannot be reached from here, and still cleans up', async () => {
    const { fake, ctl, written } = await setup()
    fake.results.push(staged, { code: 1, stdout: '', stderr: '' }, ok)
    await expect(ctl.perform(install)).rejects.toThrow('Could not prepare')
    fake.results.push(staged, { code: 0, stdout: '/home/me/x\n', stderr: '' }, ok)
    await expect(ctl.perform(install)).rejects.toThrow('Could not prepare')
    expect(written).toHaveLength(0)
    expect(fake.calls.filter((call) => call.options.input?.includes('Remove-Item'))).toHaveLength(2)
  })

  it('reports a declined prompt, and still cleans up', async () => {
    const { fake, ctl, dir } = await setup()
    fake.results.push(staged, converted, { code: 3, stdout: '', stderr: '' }, ok)
    await expect(ctl.perform(install)).rejects.toThrow('cancelled. Nothing changed')
    expect(fake.calls[3]?.options.input).toContain('Remove-Item')
    expect(await loadTurn(dir)).toBeUndefined()
  })

  it('reports a failure in the elevated window, saves no settings, and ignores a failing clean-up', async () => {
    const { fake, ctl, dir } = await setup()
    fake.results.push(staged, converted, { code: 1, stdout: '', stderr: '' }, new Error('gone'))
    const outcome = await ctl.perform(install)
    expect(outcome).toEqual({
      ok: false,
      text: 'The administrator window reported a problem. Read it, fix it and run the command again.',
    })
    expect(await loadTurn(dir)).toBeUndefined()
  })

  it('prints a notice that names the ports and the limit', () => {
    expect(NOTICE).toContain('3478 UDP and TCP, 443 TCP')
    expect(NOTICE).toContain('never to your home network')
  })
})

describe('checkRelayPorts', () => {
  it('accepts a normal range and refuses odd ones', () => {
    expect(checkRelayPorts('49160-49199')).toBe('49160-49199')
    for (const bad of [
      '',
      '49160',
      '49199-49160',
      '80-90',
      '1000-2000',
      '3000-3500',
      '49160-70000',
      '1024-3000',
      '49160-50160',
      'a-b',
    ]) {
      expect(() => checkRelayPorts(bad)).toThrow('--relay-ports')
    }
    expect(checkRelayPorts('49160-50159')).toBe('49160-50159')
  })
})

describe('uninstall', () => {
  it('removes the service, the firewall rules and both folders, then the local files', async () => {
    const { fake, ctl, dir } = await setup()
    await saveTurn(dir, settings)
    await ensureTurnSecret(dir)
    await storeDdnsPassword(dir, 'abc12345def67890')
    fake.results.push(ok)
    expect((await ctl.perform({ action: 'uninstall' })).ok).toBe(true)
    expect(elevatedOf(fake.calls[0]?.options.input)).toBe(uninstallScript())
    expect(await loadTurn(dir)).toBeUndefined()
    expect(await readDdnsPassword(dir)).toBeUndefined()
    const script = uninstallScript()
    expect(script).toContain('sc.exe delete copypasta-turn')
    expect(script).toContain('Remove-NetFirewallRule')
    expect(script).toContain("Wipe (Join-Path $env:ProgramFiles 'copy-pasta-turn')")
    expect(script).toContain("Wipe (Join-Path $env:ProgramData 'copy-pasta-turn')")
  })

  it('keeps the local files when the administrator window failed', async () => {
    const { fake, ctl, dir } = await setup()
    await saveTurn(dir, settings)
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    expect((await ctl.perform({ action: 'uninstall' })).ok).toBe(false)
    expect(await loadTurn(dir)).toEqual(settings)
  })
})

describe('status', () => {
  const running = { code: 0, stdout: '        STATE              : 4  RUNNING', stderr: '' }

  it('lists what is installed and what is set, without printing a secret', async () => {
    const { fake, ctl, dir } = await setup()
    await saveTurn(dir, settings)
    const secret = await ensureTurnSecret(dir)
    await storeDdnsPassword(dir, 'abc12345def67890')
    fake.results.push(running, { code: 0, stdout: '4\r\n', stderr: '' })
    const outcome = await ctl.perform({ action: 'status' })
    expect(outcome.text).toBe(
      [
        'installed: yes',
        'service: running',
        'firewall rules: 4 (4 expected)',
        'name: turn.example.com',
        'relay ports: 49160-49199',
        'secret: stored here (copypasta turn secret)',
        'dynamic DNS password: stored',
      ].join('\n'),
    )
    expect(outcome.text).not.toContain(secret)
    expect(fake.calls[0]?.args).toEqual(['query', 'copypasta-turn'])
  })

  it('says so when nothing is installed or the answers cannot be read', async () => {
    const { fake, ctl } = await setup({ exists: false })
    fake.results.push({ code: 1060, stdout: '', stderr: '' }, { code: 1, stdout: 'x', stderr: '' })
    const text = (await ctl.perform({ action: 'status' })).text
    expect(text).toContain('installed: no')
    expect(text).toContain('service: not found')
    expect(text).toContain('firewall rules: unknown')
    expect(text).toContain('name: not set')
    expect(text).toContain('secret: not made')
    expect(text).toContain('dynamic DNS password: not set')
  })

  it('tells a stopped service from a running one', async () => {
    const { fake, ctl } = await setup()
    fake.results.push({ code: 0, stdout: 'STATE : 1 STOPPED', stderr: '' }, ok)
    expect((await ctl.perform({ action: 'status' })).text).toContain('service: stopped')
  })
})

describe('test', () => {
  it('runs the server program in its test mode with the secret on standard input only', async () => {
    const { fake, ctl, dir } = await setup()
    await saveTurn(dir, settings)
    const secret = await ensureTurnSecret(dir)
    fake.results.push({
      code: 0,
      stdout: 'ok     dns the name resolves to 203.0.113.9\nok     udp fine\n',
      stderr: '',
    })
    const outcome = await ctl.perform({ action: 'test' })
    expect(outcome).toEqual({
      ok: true,
      text: 'ok     dns the name resolves to 203.0.113.9\nok     udp fine',
    })
    expect(fake.calls[0]?.file).toBe(TURN_EXE)
    expect(fake.calls[0]?.args).toEqual(['test', '--name', 'turn.example.com', '--secret-stdin'])
    expect(fake.calls[0]?.options.input).toBe(`${secret}\n`)
  })

  it('shows the failing step and why a router can cause it', async () => {
    const { fake, ctl, dir } = await setup()
    await saveTurn(dir, settings)
    await ensureTurnSecret(dir)
    fake.results.push({
      code: 1,
      stdout: 'ok     dns x\nFAILED tcp connect: refused\n',
      stderr: '',
    })
    const outcome = await ctl.perform({ action: 'test' })
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('FAILED tcp connect: refused')
    expect(outcome.text).toContain('loop traffic for their own')
    fake.results.push({ code: 2, stdout: '', stderr: 'usage problem\n' })
    expect((await ctl.perform({ action: 'test' })).text).toContain('usage problem')
  })

  it('says when it is not installed, or ran out of time', async () => {
    const missing = await setup({ exists: false })
    expect((await missing.ctl.perform({ action: 'test' })).text).toContain('not installed')
    const { fake, ctl, dir } = await setup()
    expect((await ctl.perform({ action: 'test' })).ok).toBe(false)
    await saveTurn(dir, settings)
    await ensureTurnSecret(dir)
    fake.results.push(new Error('process timed out'))
    expect((await ctl.perform({ action: 'test' })).text).toContain('did not finish in time')
  })
})

describe('secret', () => {
  it('prints nothing secret and shows how to give the relay the secret and the addresses', async () => {
    const { ctl, dir } = await setup()
    await saveTurn(dir, settings)
    const secret = await ensureTurnSecret(dir)
    const outcome = await ctl.perform({ action: 'secret', print: false })
    expect(outcome.ok).toBe(true)
    expect(outcome.raw).toBeUndefined()
    expect(outcome.text).not.toContain(secret)
    expect(outcome.text).toContain(
      'copypasta turn secret --print-for-vercel | vercel env add TURN_SECRET production',
    )
    expect(outcome.text).toContain(
      'turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp,turns:turn.example.com:443?transport=tcp',
    )
  })

  it('uses a placeholder name before install', async () => {
    const { ctl, dir } = await setup()
    await ensureTurnSecret(dir)
    expect((await ctl.perform({ action: 'secret', print: false })).text).toContain(
      'turn:turn.example.com:3478',
    )
  })

  it('prints the bare secret only when the output is piped', async () => {
    const { ctl, dir } = await setup()
    const secret = await ensureTurnSecret(dir)
    expect(await ctl.perform({ action: 'secret', print: true })).toEqual({
      ok: true,
      text: secret,
      raw: true,
    })
    const terminal = await setup({ tty: true })
    await ensureTurnSecret(terminal.dir)
    await expect(terminal.ctl.perform({ action: 'secret', print: true })).rejects.toThrow(
      'not printing the secret to a terminal',
    )
  })

  it('says to install first when there is no secret', async () => {
    const { ctl } = await setup()
    for (const print of [false, true]) {
      const outcome = await ctl.perform({ action: 'secret', print })
      expect(outcome.ok).toBe(false)
      expect(outcome.text).toContain('copypasta turn install')
    }
  })
})

describe('ddns set', () => {
  it('reads the password hidden, stores it 0600 and says what happens next', async () => {
    const { ctl, dir, typed } = await setup({ hidden: 'abcdef0123456789abcdef0123456789\n' })
    await saveTurn(dir, settings)
    const outcome = await ctl.perform({ action: 'ddns-set' })
    expect(outcome.ok).toBe(true)
    expect(outcome.text).toContain('every 5 minutes')
    expect(outcome.text).toContain('turn.example.com')
    expect(outcome.text).not.toContain('abcdef0123456789')
    expect(typed.join()).toContain('not shown as you type')
    expect(await readDdnsPassword(dir)).toBe('abcdef0123456789abcdef0123456789')
    expect((await stat(join(dir, 'ddns-password'))).mode & 0o777).toBe(0o600)
  })

  it('records the router as the home network, and keeps that when the server is installed again', async () => {
    const { ctl, dir, fake } = await setup({ hidden: 'abcdef0123456789' })
    await saveTurn(dir, settings)
    await ctl.perform({ action: 'ddns-set' })
    expect((await loadTurn(dir))?.homeGateway).toBe(HOME)
    fake.results.push(staged, converted, ok, ok)
    await ctl.perform(install)
    expect((await loadTurn(dir))?.homeGateway).toBe(HOME)
  })

  it('refuses when it cannot tell which network this is, before it asks for the password', async () => {
    const { ctl, dir, typed } = await setup({ hidden: 'abcdef0123456789', gateway: null })
    await saveTurn(dir, settings)
    await expect(ctl.perform({ action: 'ddns-set' })).rejects.toThrow('run this at home')
    expect(typed).toEqual([])
    expect(await readDdnsPassword(dir)).toBeUndefined()
    expect((await loadTurn(dir))?.homeGateway).toBeUndefined()
  })

  it('reads the password from standard input when it is piped, and can set the address service', async () => {
    const { ctl, dir } = await setup({ stdin: 'abcdef0123456789\nextra\n' })
    await saveTurn(dir, settings)
    await ctl.perform({ action: 'ddns-set', ipService: 'https://ip.example.com/' })
    expect(await readDdnsPassword(dir)).toBe('abcdef0123456789')
    expect((await loadTurn(dir))?.ipService).toBe('https://ip.example.com/')
  })

  it('refuses before the server is installed, a cancelled prompt, an odd password, an unsafe service', async () => {
    const fresh = await setup({ stdin: 'abcdef0123456789' })
    expect((await fresh.ctl.perform({ action: 'ddns-set' })).ok).toBe(false)

    const cancelled = await setup({ stdin: '' })
    await saveTurn(cancelled.dir, settings)
    await expect(cancelled.ctl.perform({ action: 'ddns-set' })).rejects.toThrow(
      'does not look like',
    )

    for (const hidden of ['short', 'has space 1234567890', 'x'.repeat(200)]) {
      const odd = await setup({ hidden })
      await saveTurn(odd.dir, settings)
      await expect(odd.ctl.perform({ action: 'ddns-set' })).rejects.toThrow('does not look like')
      expect(await readDdnsPassword(odd.dir)).toBeUndefined()
    }
    const unsafe = await setup({ stdin: 'abcdef0123456789' })
    await saveTurn(unsafe.dir, settings)
    for (const service of ['http://ip.example.com/', 'not a url']) {
      await expect(unsafe.ctl.perform({ action: 'ddns-set', ipService: service })).rejects.toThrow(
        'https',
      )
    }
    expect(await readDdnsPassword(unsafe.dir)).toBeUndefined()
  })

  it('stops quietly when the prompt is cancelled with Ctrl-C', async () => {
    const fake = new FakeRun()
    const dir = await scratchDir()
    await saveTurn(dir, settings)
    const ctl = createTurnCtl({
      run: fake.run,
      dir,
      readExe: async () => EXE,
      exists: () => true,
      writeFile: async () => undefined,
      stdoutIsTty: false,
      stdinIsTty: true,
      write: () => undefined,
      readHidden: async () => undefined,
      readStdin: async () => '',
      readGateway: async () => HOME,
    })
    await expect(ctl.perform({ action: 'ddns-set' })).rejects.toThrow('cancelled')
  })
})
