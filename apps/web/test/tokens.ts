export const NOW = 1_700_000_000_000

// The phone only reads the claims, so a made-up signature is enough for tests.
export function makeToken(exp: number, sub = 'device:dev1'): string {
  const payload = Buffer.from(JSON.stringify({ sub, exp })).toString('base64url')
  return `${payload}.c2ln`
}

export const refreshedToken = (n: number): string => makeToken(NOW + 3_600_000, `device:t${n}`)
