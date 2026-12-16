// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const SELF = 'apps/web/src/csp.test.ts'
const BINARY = /\.(png|ico|jpg|woff2?|lock)$/

function tracked(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'utf8' })
    .split('\0')
    .filter((file) => file && file !== SELF && !BINARY.test(file) && file !== 'pnpm-lock.yaml')
}

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .map(([name, ...sources]) => [name ?? '', sources]),
  )
}

describe('the Content-Security-Policy', () => {
  const vercel = JSON.parse(readFileSync(join(repo, 'apps/web/vercel.json'), 'utf8')) as {
    headers: { headers: { key: string; value: string }[] }[]
  }
  const policy = vercel.headers
    .flatMap((entry) => entry.headers)
    .find((header) => header.key === 'Content-Security-Policy')?.value

  it('lets the app reach only its own origin, so no one edits it for their own domain', () => {
    expect(directives(policy ?? '').get('connect-src')).toEqual(["'self'"])
  })

  it('names no host in any source list', () => {
    for (const [name, sources] of directives(policy ?? '')) {
      for (const source of sources) {
        expect(source, name).not.toMatch(/^[a-z][a-z0-9+.-]*:\/\//i)
        expect(source, name).not.toMatch(/^\*?\.?[a-z0-9-]+\.[a-z0-9.-]+$/i)
      }
    }
  })

  it('is not worked around with a host in any tracked file', () => {
    const offenders = tracked().filter((file) =>
      readFileSync(join(repo, file), 'utf8')
        .split('\n')
        .some((line) => /connect-src[^"`]*\b(?:wss?|https?):\/\/[a-z0-9]/i.test(line)),
    )
    expect(offenders).toEqual([])
  })
})
