import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { POWERSHELL } from './clipboard.ts'
import { HELPER_EXE } from './helper.ts'
import {
  clearPinScript,
  createHelperCtl,
  installScript,
  launchScript,
  setPinScript,
  uninstallScript,
  WARNING,
} from './helperctl.ts'

const SOURCE = Buffer.from('class Source {}')
const SID = 'S-1-5-21-1-2-3-1001'
const STAGE = 'C:\\Users\\me\\AppData\\Local\\Temp\\copypasta-0123'
const staged = { code: 0, stdout: `${SID}\r\n${STAGE}\r\n`, stderr: '' }
const ok = { code: 0, stdout: '', stderr: '' }

function setup(options: { exists?: boolean } = {}) {
  const fake = new FakeRun()
  const ctl = createHelperCtl({
    run: fake.run,
    readSource: async () => SOURCE,
    exists: (path) => options.exists !== false && path === HELPER_EXE,
  })
  return { fake, ctl }
}

// The script that the elevated window runs, as it was sent on the command line.
function elevatedOf(input: string | undefined): string {
  const encoded = /'-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(input ?? '')?.[1] ?? ''
  return Buffer.from(encoded, 'base64').toString('utf16le')
}

describe('install', () => {
  it('stages the source, asks for one administrator window and cleans up', async () => {
    const { fake, ctl } = setup()
    fake.results.push(staged, ok, ok)
    expect(await ctl.perform('install')).toEqual({
      ok: true,
      text: 'The helper is installed. Next: copypasta helper set-pin',
    })
    expect(fake.calls.map((call) => call.file)).toEqual([POWERSHELL, POWERSHELL, POWERSHELL])
    const [stage, launch, clean] = fake.calls
    expect(stage?.options.input).toContain(SOURCE.toString('base64'))
    expect(launch?.options.input).toContain('-Verb RunAs')
    expect(clean?.options.input).toContain(`Remove-Item -LiteralPath '${STAGE}'`)
  })

  it('hands the administrator window the hash, the user id and the stage folder only', async () => {
    const { fake, ctl } = setup()
    fake.results.push(staged, ok, ok)
    await ctl.perform('install')
    const script = elevatedOf(fake.calls[1]?.options.input)
    expect(script.startsWith(`$stage = '${STAGE}'; $sid = '${SID}'; $expected = '`)).toBe(true)
    expect(script).toMatch(/\$expected = '[0-9a-f]{64}'/)
    expect(script).toContain(installScript())
  })

  it('compiles with the .NET Framework compiler, makes a service and sets no sleep on mains power', () => {
    const script = installScript()
    expect(script).toContain('Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe')
    expect(script).toContain('$env:ProgramFiles')
    expect(script).toContain('New-Service -Name copypasta-helper')
    expect(script).toContain('-StartupType Automatic')
    expect(script).toContain('powercfg /change standby-timeout-ac 0')
    expect(script).toContain('powercfg /change hibernate-timeout-ac 0')
    expect(script).not.toContain('timeout-dc')
    expect(script).not.toContain('monitor-timeout')
  })

  it('checks the source against the hash before it compiles, and saves the old power values first', () => {
    const script = installScript()
    expect(script.indexOf('$hash -ne $expected')).toBeLessThan(script.indexOf('& $csc'))
    expect(script.indexOf('power.json')).toBeLessThan(script.indexOf('powercfg /change'))
    expect(script).toContain('if (-not (Test-Path $power))')
    expect(script.indexOf('--self-test')).toBeLessThan(script.indexOf('New-Service'))
  })

  it('keeps the data folder to SYSTEM and administrators', () => {
    const script = installScript()
    expect(script).toContain("'S-1-5-18', 'S-1-5-32-544'")
    expect(script).toContain('SetAccessRuleProtection($true, $false)')
  })

  it('stops with a plain message when the staged files cannot be made', async () => {
    const { fake, ctl } = setup()
    fake.results.push({ code: 1, stdout: '', stderr: 'x' })
    await expect(ctl.perform('install')).rejects.toThrow('Could not prepare')
    fake.results.push({ code: 0, stdout: `bad\r\n${STAGE}`, stderr: '' })
    await expect(ctl.perform('install')).rejects.toThrow('Could not prepare')
    fake.results.push({ code: 0, stdout: `${SID}\r\nC:\\a'; calc`, stderr: '' })
    await expect(ctl.perform('install')).rejects.toThrow('Could not prepare')
    expect(fake.calls.length).toBe(3)
  })

  it('reports a declined prompt, and still cleans up', async () => {
    const { fake, ctl } = setup()
    fake.results.push(staged, { code: 3, stdout: '', stderr: '' }, ok)
    await expect(ctl.perform('install')).rejects.toThrow('cancelled. Nothing changed')
    expect(fake.calls[2]?.options.input).toContain('Remove-Item')
  })

  it('reports a failure in the elevated window, and ignores a failing clean-up', async () => {
    const { fake, ctl } = setup()
    fake.results.push(staged, { code: 1, stdout: '', stderr: '' }, new Error('gone'))
    const outcome = await ctl.perform('install')
    expect(outcome.ok).toBe(false)
    expect(outcome.text).toContain('administrator window reported a problem')
  })
})

describe('the other commands', () => {
  it.each([
    ['uninstall', uninstallScript(), 'The helper is removed.'],
    ['set-pin', setPinScript(), 'The PIN is stored.'],
    ['clear-pin', clearPinScript(), 'The PIN is deleted.'],
  ] as const)(
    '%s asks for one administrator window with a fixed script',
    async (action, script, text) => {
      const { fake, ctl } = setup()
      fake.results.push(ok)
      expect(await ctl.perform(action)).toEqual({ ok: true, text })
      expect(fake.calls).toHaveLength(1)
      expect(elevatedOf(fake.calls[0]?.options.input)).toBe(script)
      expect(fake.calls[0]?.args).not.toContain(script)
    },
  )

  it('uninstall removes the service, the files and the PIN, and restores the power values', () => {
    const script = uninstallScript()
    expect(script).toContain('sc.exe delete copypasta-helper')
    expect(script).toContain('Wipe $dir')
    expect(script).toContain('Wipe $data')
    expect(script).toContain('powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP STANDBYIDLE')
    expect(script).toContain('powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP HIBERNATEIDLE')
    expect(script.indexOf('/setactive')).toBeLessThan(script.lastIndexOf('Wipe $data'))
  })

  it('set-pin asks for the PIN hidden, protects it with DPAPI for the machine and keeps it to SYSTEM', () => {
    const script = setPinScript()
    expect(script).toContain('-AsSecureString')
    expect(script).toContain("ProtectedData]::Protect($bytes, $entropy, 'LocalMachine')")
    expect(script).toContain("New-Object Security.Principal.SecurityIdentifier 'S-1-5-18'")
    expect(script).not.toMatch(/Write-Host \$[ab]\b/)
    expect(script).not.toMatch(/Out-File|Set-Content|\| Out-Host/)
  })

  it('a declined prompt for set-pin changes nothing and says so', async () => {
    const { fake, ctl } = setup()
    fake.results.push({ code: 3, stdout: '', stderr: '' })
    await expect(ctl.perform('set-pin')).rejects.toThrow('cancelled')
  })

  it('never sends a PIN: no run call has input other than a fixed script', async () => {
    const { fake, ctl } = setup()
    fake.results.push(ok)
    await ctl.perform('set-pin')
    expect(fake.calls[0]?.options.input).toBe(launchScript(setPinScript(), ''))
  })

  it('wraps every elevated script so that it waits for the person to read it', () => {
    for (const script of [installScript(), uninstallScript(), setPinScript(), clearPinScript()]) {
      expect(script).toContain("Read-Host 'Press Enter to close this window'")
      expect(script).toContain('exit $code')
    }
  })
})

describe('the data folder cannot be taken over', () => {
  const folderChecks = (script: string) => {
    expect(script).toContain('[IO.Directory]::Delete($data)')
    expect(script).toContain('ReparsePoint')
    expect(script.indexOf('CreateDirectory($data, $folder)')).toBeLessThan(
      script.indexOf('GetOwner('),
    )
    expect(script).toContain("$owner -ne 'S-1-5-18' -and $owner -ne 'S-1-5-32-544'")
    expect(script).toContain('belongs to someone else')
    expect(script.indexOf('GetOwner(')).toBeLessThan(
      script.indexOf('SetAccessControl($data, $folder)'),
    )
  }

  it('checks the folder in the install script before anything is written to it', () => {
    const script = installScript()
    folderChecks(script)
    expect(script.indexOf('belongs to someone else')).toBeLessThan(
      script.indexOf("$power = Join-Path $data 'power.json'"),
    )
  })

  it('checks the folder in the set-pin script before any PIN file is written', () => {
    const script = setPinScript()
    folderChecks(script)
    expect(script.indexOf('belongs to someone else')).toBeLessThan(
      script.indexOf("Put (Join-Path $data 'pin.dat')"),
    )
  })

  it('makes the PIN files new, with their ACL given at creation, and a random extra secret of its own', () => {
    const script = setPinScript()
    expect(script).toContain('[IO.File]::Delete($path)')
    expect(script).toContain('[IO.FileMode]::CreateNew')
    expect(script).toContain(
      '[IO.FileSecurity]'.replace(
        '[IO.FileSecurity]',
        'New-Object Security.AccessControl.FileSecurity',
      ),
    )
    expect(script.indexOf('$lock.AddAccessRule')).toBeLessThan(
      script.indexOf('New-Object IO.FileStream'),
    )
    expect(script).toContain('RNGCryptoServiceProvider')
    expect(script).toContain("'pin.ent'")
    expect(script).not.toContain('copy-pasta helper pin v1')
    expect(script).not.toContain('Remove-Item')
    expect(script).not.toContain('WriteAllBytes')
  })

  it('uninstalls without following a link, and does not read power settings from a folder that is not ours', () => {
    const script = uninstallScript()
    expect(script).not.toContain('Remove-Item')
    expect(script).toContain('function Wipe')
    expect(script).toContain(
      'if ($isDir -and -not $isLink) { Wipe $entry } elseif ($isDir) { [IO.Directory]::Delete($entry) }',
    )
    expect(script).toContain('-band 0x400) -ne 0) { [IO.Directory]::Delete($path); return }')
    expect(script).toContain('the saved power settings are not read')
  })

  it('clears the PIN files by deleting them, links included, never writing through them', () => {
    const script = clearPinScript()
    expect(script).toContain("'pin.dat', 'pin.ent'")
    expect(script).toContain('[IO.File]::Delete(')
    expect(script).not.toContain('Remove-Item')
  })
})

describe('status', () => {
  const running = { code: 0, stdout: '        STATE              : 4  RUNNING', stderr: '' }

  it('says installed, running, and whether a PIN is stored', async () => {
    const { fake, ctl } = setup()
    fake.results.push(running, { code: 0, stdout: '{"ok":true,"pin":true}', stderr: '' })
    expect(await ctl.perform('status')).toEqual({
      ok: true,
      text: 'installed: yes\nservice: running\nPIN: stored',
    })
    expect(fake.calls[0]?.args).toEqual(['query', 'copypasta-helper'])
  })

  it('says when no PIN is stored', async () => {
    const { fake, ctl } = setup()
    fake.results.push(running, { code: 0, stdout: '{"ok":true,"pin":false}', stderr: '' })
    expect((await ctl.perform('status')).text).toContain('PIN: not stored')
  })

  it('does not know the PIN when the service is stopped', async () => {
    const { fake, ctl } = setup()
    fake.results.push({ code: 0, stdout: 'STATE : 1  STOPPED', stderr: '' })
    expect((await ctl.perform('status')).text).toBe(
      'installed: yes\nservice: stopped\nPIN: unknown (the service is not running)',
    )
    expect(fake.calls).toHaveLength(1)
  })

  it('says not installed when there is nothing', async () => {
    const { fake, ctl } = setup({ exists: false })
    fake.results.push({ code: 1, stdout: 'FAILED 1060', stderr: '' })
    expect((await ctl.perform('status')).text).toBe(
      'installed: no\nservice: not found\nPIN: unknown (the service is not running)',
    )
  })
})

describe('the warning', () => {
  it('says what the helper allows, in plain words', () => {
    expect(WARNING).toContain('click "Yes"')
    expect(WARNING).toContain('unlock the screen')
    expect(WARNING).toContain('SECURITY.md')
  })
})
