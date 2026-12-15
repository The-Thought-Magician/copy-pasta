import { fromBase64Url, fromUtf8 } from '@copy-pasta/protocol'

// The relay counts a token as valid while exp is greater than the time in milliseconds.
// A token that cannot be read counts as expired: the relay would refuse it too.
export function tokenExpired(token: string, now: number): boolean {
  try {
    const claims: unknown = JSON.parse(fromUtf8(fromBase64Url(token.split('.', 1).join(''))))
    const exp =
      typeof claims === 'object' && claims !== null && 'exp' in claims ? claims.exp : undefined
    return typeof exp !== 'number' || exp <= now
  } catch {
    return true
  }
}
