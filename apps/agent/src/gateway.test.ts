import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { POWERSHELL } from './clipboard.ts'
import { createGatewayReader, GATEWAY_SCRIPT } from './gateway.ts'

describe('the home network check', () => {
  it('reads the hardware address of the default gateway with one PowerShell call', async () => {
    const fake = new FakeRun()
    fake.results.push({ code: 0, stdout: 'aa-bb-cc-00-11-22\r\n', stderr: '' })
    expect(await createGatewayReader(fake.run)()).toBe('AA-BB-CC-00-11-22')
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.file).toBe(POWERSHELL)
    expect(fake.calls[0]?.options.input).toBe(GATEWAY_SCRIPT)
  })

  it('asks for the default route, and wakes the neighbour entry once if it is empty', () => {
    expect(GATEWAY_SCRIPT).toContain("Get-NetRoute -DestinationPrefix '0.0.0.0/0'")
    expect(GATEWAY_SCRIPT).toContain('Get-NetNeighbor')
    expect(GATEWAY_SCRIPT).toContain('ping.exe -n 1')
  })

  it.each([
    ['', 0],
    ['not a hardware address\n', 0],
    ['AA-BB-CC-00-11-22', 1],
    ['AA-BB-CC-00-11-22\n', 1],
  ])('answers %j with code %i', async (stdout, code) => {
    const fake = new FakeRun()
    fake.results.push({ code, stdout, stderr: '' })
    expect(await createGatewayReader(fake.run)()).toBe(undefined)
  })

  it('answers nothing when PowerShell cannot run', async () => {
    const fake = new FakeRun()
    fake.results.push(new Error('no powershell'))
    expect(await createGatewayReader(fake.run)()).toBe(undefined)
  })
})
