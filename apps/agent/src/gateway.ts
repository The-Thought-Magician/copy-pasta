import { POWERSHELL } from './clipboard.ts'
import { ARGS } from './helperctl.ts'
import type { Run } from './run.ts'

// "Is the laptop at home?" is answered by who the default gateway is: the hardware address of the router that the
// laptop reaches the Internet through. It is stored when `copypasta turn ddns set` runs at home, and compared before
// the dynamic DNS name is moved, so that a café's address never replaces the home one.
const HARDWARE_ADDRESS = /^[0-9A-F]{2}(?:-[0-9A-F]{2}){5}$/
const TIMEOUT_MS = 20_000

export const GATEWAY_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$hop = (Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Where-Object { $_.NextHop -ne '0.0.0.0' } | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1).NextHop",
  'if (-not $hop) { exit 1 }',
  "function Mac { (Get-NetNeighbor -IPAddress $hop -AddressFamily IPv4 | Where-Object { $_.LinkLayerAddress -and $_.LinkLayerAddress -ne '00-00-00-00-00-00' } | Select-Object -First 1).LinkLayerAddress }",
  '$mac = Mac',
  'if (-not $mac) { ping.exe -n 1 -w 700 $hop | Out-Null; $mac = Mac }',
  'if (-not $mac) { exit 1 }',
  '[Console]::Out.WriteLine($mac.ToUpper())',
  '',
].join('\n')

/** The hardware address of the default gateway, such as AA-BB-CC-00-11-22, or undefined when it cannot be read. */
export function createGatewayReader(run: Run): () => Promise<string | undefined> {
  return async () => {
    const result = await run(POWERSHELL, ARGS, {
      input: GATEWAY_SCRIPT,
      cwd: '/mnt/c',
      timeoutMs: TIMEOUT_MS,
    }).catch(() => undefined)
    const text = result?.stdout.trim().toUpperCase()
    return result?.code === 0 && text !== undefined && HARDWARE_ADDRESS.test(text)
      ? text
      : undefined
  }
}
