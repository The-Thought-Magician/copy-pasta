import { describe, expect, it } from 'vitest'
import { MAX_URL, parseLink } from './link.ts'

describe('parseLink', () => {
  it.each([
    ['https://example.com', 'https://example.com/'],
    ['http://example.com/a b?x=1&y=2#frag', 'http://example.com/a%20b?x=1&y=2#frag'],
    ['HTTPS://EXAMPLE.com:8443/Path', 'https://example.com:8443/Path'],
    ['https://example.com/\tx\n', 'https://example.com/x'],
    ['https://example.com/%PATH%', 'https://example.com/%PATH%'],
  ])('accepts %s and returns the serialized form', (text, href) => {
    expect(parseLink(text)).toBe(href)
  })

  it.each([
    ['empty', ''],
    ['not a URL', 'example.com'],
    ['file scheme', 'file:///etc/passwd'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['ftp scheme', 'ftp://example.com/'],
    ['custom scheme', 'ms-settings:privacy'],
    ['user name', 'https://user@example.com/'],
    ['user and password', 'https://user:pass@example.com/'],
    ['password only', 'https://:pass@example.com/'],
    ['leading space then dash', ' --flag'],
  ])('refuses %s', (_name, text) => {
    expect(parseLink(text)).toBeUndefined()
  })

  it('keeps the limit on the text and on the serialized form', () => {
    const base = 'https://example.com/'
    expect(parseLink(base + 'a'.repeat(MAX_URL - base.length))).toBeDefined()
    expect(parseLink(base + 'a'.repeat(MAX_URL - base.length + 1))).toBeUndefined()
    expect(parseLink(base + '/ x'.repeat(600))).toBeUndefined()
  })
})
