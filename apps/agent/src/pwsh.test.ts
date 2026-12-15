import { describe, expect, it } from 'vitest'
import { guarded } from './pwsh.ts'

describe('guarded', () => {
  it('makes one line so that a failing statement cannot be followed by the next one', () => {
    const script = guarded(['$a = 1', 'Write-Output $a'])
    expect(script).toBe(
      "try { $ErrorActionPreference = 'Stop'; $a = 1; Write-Output $a } catch { exit 1 }; exit 0\n",
    )
    expect(script.trimEnd()).not.toContain('\n')
  })
})
