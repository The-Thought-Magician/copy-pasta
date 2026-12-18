// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('./styles.css', import.meta.url)), 'utf8')

// The light tokens are in the first :root block, the dark ones in the one inside the dark media query.
function tokens(block: string): Record<string, string> {
  const found: Record<string, string> = {}
  for (const [, name, value] of block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\b/gi)) {
    found[name as string] = value as string
  }
  return found
}

const light = tokens(
  css.slice(css.indexOf(':root {'), css.indexOf('@media (prefers-color-scheme: dark)')),
)
const dark = {
  ...light,
  ...tokens(
    css.slice(css.indexOf('@media (prefers-color-scheme: dark)'), css.indexOf('* {\n  box-sizing')),
  ),
}

function channel(value: number): number {
  const c = value / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16)
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  )
}

export function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

describe('colour tokens', () => {
  it('reads both palettes', () => {
    expect(light.bg).toBe('#f2f2f7')
    expect(dark.bg).toBe('#000000')
  })

  describe.each([
    ['light', light],
    ['dark', dark],
  ])('%s', (_name, t) => {
    it.each([
      ['line', 'bg'],
      ['line', 'surface'],
      ['line', 'track'],
      ['accent', 'bg'],
      ['accent', 'surface'],
      ['danger', 'bg'],
      ['danger', 'surface'],
    ])('keeps %s at 3:1 or more against %s', (front, back) => {
      expect(
        contrast(t[front as string] as string, t[back as string] as string),
      ).toBeGreaterThanOrEqual(3)
    })

    it.each([
      ['fg', 'bg'],
      ['fg', 'surface'],
      ['muted', 'bg'],
      ['muted', 'surface'],
      ['muted', 'track'],
      ['accent', 'bg'],
      ['accent', 'surface'],
      ['danger', 'bg'],
      ['danger', 'surface'],
      ['ok', 'bg'],
      ['ok', 'surface'],
      ['on-accent', 'accent'],
      ['fg', 'segment'],
      ['fg', 'track'],
    ])('keeps the text colour %s at 4.5:1 or more on %s', (front, back) => {
      expect(
        contrast(t[front as string] as string, t[back as string] as string),
      ).toBeGreaterThanOrEqual(4.5)
    })
  })
})
