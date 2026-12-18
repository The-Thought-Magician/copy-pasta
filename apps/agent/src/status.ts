import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { POWERSHELL } from './clipboard.ts'
import { guarded } from './pwsh.ts'
import type { Run } from './run.ts'

export type LaptopStatus = {
  uptime: number
  battery: { percent: number; charging: boolean } | null
}
export type Status = { read(): Promise<LaptopStatus> }

const TIMEOUT_MS = 10_000
const FAILED = 'status could not be read'

// Windows uptime, not the uptime of WSL, which restarts on its own.
// Both times are UTC so that a change of clock or daylight saving cannot skew it.
const SCRIPT = guarded([
  '$os = Get-CimInstance Win32_OperatingSystem',
  '$up = [int64][math]::Floor(([DateTime]::UtcNow - $os.LastBootUpTime.ToUniversalTime()).TotalSeconds)',
  '$b = Get-CimInstance Win32_Battery | Select-Object -First 1',
  '[Console]::Out.WriteLine($up)',
  "if ($b) { [Console]::Out.WriteLine(([string]$b.EstimatedChargeRemaining) + ' ' + ([string]$b.BatteryStatus)) } else { [Console]::Out.WriteLine('none') }",
])

// Win32_Battery.BatteryStatus: 2 is on mains power, 6 to 9 are the charging states and 11 is partly charged.
// 3 (fully charged), 1, 4 and 5 (on battery) and 10 (unknown) are not charging.
// Many laptops report 2 when full on mains power, so a full battery never counts as charging.
const CHARGING = new Set([2, 6, 7, 8, 9, 11])

function percentOf(text: string | undefined): number | undefined {
  if (text === undefined || !/^\d{1,3}$/.test(text)) return undefined
  const percent = Number(text)
  return percent <= 100 ? percent : undefined
}

export function createWindowsStatus(run: Run): Status {
  return {
    async read() {
      const result = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', '-'], {
        input: SCRIPT,
        cwd: '/mnt/c',
        timeoutMs: TIMEOUT_MS,
      })
      // The first line is the uptime; the second is "percent status", or "none" without a battery.
      const parsed = /^(\d{1,12})\r?\n(?:(\d{1,3}) (\d{1,2}))?/.exec(result.stdout.trim())
      if (result.code !== 0 || !parsed) throw new Error(FAILED)
      const percent = percentOf(parsed[2])
      const battery =
        percent === undefined
          ? null
          : { percent, charging: percent < 100 && CHARGING.has(Number(parsed[3])) }
      return { uptime: Number(parsed[1]), battery }
    },
  }
}

type UnixStatusDeps = { run: Run; root: string; now(): number }

async function linuxBattery(root: string): Promise<LaptopStatus['battery']> {
  const base = join(root, 'sys/class/power_supply')
  const names = await readdir(base).catch(() => [])
  for (const name of names.filter((entry) => /^BAT\d+$/.test(entry)).sort()) {
    try {
      const capacity = (await readFile(join(base, name, 'capacity'), 'utf8')).trim()
      const status = (await readFile(join(base, name, 'status'), 'utf8')).trim()
      const percent = percentOf(capacity)
      if (percent !== undefined) return { percent, charging: status === 'Charging' }
    } catch {}
  }
  return null
}

async function macBattery(run: Run): Promise<LaptopStatus['battery']> {
  const result = await run('pmset', ['-g', 'batt'], { timeoutMs: TIMEOUT_MS })
  const found = result.code === 0 ? /(\d{1,3})%;\s*([^;]+)/.exec(result.stdout) : null
  const percent = percentOf(found?.[1])
  if (!found || percent === undefined) return null
  return { percent, charging: /^(charging|finishing charge)$/.test(String(found[2]).trim()) }
}

export function createUnixStatus(
  os: 'linux' | 'darwin',
  { run, root, now }: UnixStatusDeps,
): Status {
  async function linux(): Promise<LaptopStatus> {
    const text = await readFile(join(root, 'proc/uptime'), 'utf8')
    const seconds = /^(\d{1,12})(\.\d+)?\s/.exec(text)?.[1]
    if (seconds === undefined) throw new Error(FAILED)
    return { uptime: Number(seconds), battery: await linuxBattery(root) }
  }

  async function mac(): Promise<LaptopStatus> {
    const battery = await macBattery(run)
    const boot = await run('sysctl', ['-n', 'kern.boottime'], { timeoutMs: TIMEOUT_MS })
    const since = /sec = (\d{1,12})/.exec(boot.stdout)?.[1]
    if (boot.code !== 0 || since === undefined) throw new Error(FAILED)
    return { uptime: Math.max(0, Math.floor(now() / 1000) - Number(since)), battery }
  }

  return { read: os === 'linux' ? linux : mac }
}
