import { describe, expect, it } from 'vitest'
import { MAX_NAME_BYTES, sanitizeName, withSuffix } from './winname.ts'

const bytes = (text: string) => Buffer.byteLength(text, 'utf8')

describe('sanitizeName', () => {
  it.each(['report.pdf', 'r\u00e9sum\u00e9 \u65e5\u672c\u8a9e.txt', 'a b.tar.gz', '.bashrc', 'x'])(
    'keeps the ordinary name %j',
    (name) => {
      expect(sanitizeName(name)).toBe(name)
    },
  )

  it.each([
    ['a/b\\c.txt', 'a_b_c.txt'],
    ['../../etc/passwd', '.._.._etc_passwd'],
    ['C:\\Windows\\system32', 'C__Windows_system32'],
    ['a\u0000b\n\t.txt', 'a_b__.txt'],
    ['a\u007f\u0085b', 'a__b'],
    ['<a>:"b"|c?d*', '_a___b__c_d_'],
    ['photo\u202Egnp.exe', 'photo_gnp.exe'],
    ['zero\u200bwidth', 'zero_width'],
  ])('replaces unsafe characters in %j', (name, expected) => {
    const clean = sanitizeName(name)
    expect(clean).toBe(expected)
    expect(clean).not.toMatch(/[\\/]/)
  })

  it.each([
    ['abc. . ', 'abc'],
    ['file.', 'file'],
    ['name   ', 'name'],
    ['...', 'file'],
    ['   ', 'file'],
    ['', 'file'],
    ['.', 'file'],
    ['..', 'file'],
  ])('trims trailing dots and spaces from %j', (name, expected) => {
    expect(sanitizeName(name)).toBe(expected)
  })

  it.each([
    ['CON', '_CON'],
    ['con', '_con'],
    ['NUL.txt', '_NUL.txt'],
    ['com1', '_com1'],
    ['LPT9.tar.gz', '_LPT9.tar.gz'],
    ['Aux ', '_Aux'],
    ['CON .txt', '_CON .txt'],
    ['PRN.', '_PRN'],
    ['COM\u00b9.txt', '_COM\u00b9.txt'],
  ])('prefixes the reserved device name %j', (name, expected) => {
    expect(sanitizeName(name)).toBe(expected)
  })

  it.each(['CONSOLE', 'COM10', 'COM0', 'nullable.txt', 'my.con', 'xCON.txt'])(
    'does not touch %j',
    (name) => {
      expect(sanitizeName(name)).toBe(name)
    },
  )

  it('shortens a long name and keeps the extension', () => {
    const clean = sanitizeName(`${'a'.repeat(300)}.txt`)
    expect(bytes(clean)).toBeLessThanOrEqual(MAX_NAME_BYTES)
    expect(clean.endsWith('aaa.txt')).toBe(true)
  })

  it('counts bytes and never splits a character', () => {
    for (const unit of ['\u65e5', '\u{1f600}', 'e\u0301']) {
      const clean = sanitizeName(`${unit.repeat(200)}.pdf`)
      expect(bytes(clean)).toBeLessThanOrEqual(MAX_NAME_BYTES)
      expect(clean.isWellFormed()).toBe(true)
      expect(clean.endsWith('.pdf')).toBe(true)
    }
  })

  it('shortens a long name with no useful extension', () => {
    const clean = sanitizeName(`a.${'b'.repeat(400)}`)
    expect(bytes(clean)).toBeLessThanOrEqual(MAX_NAME_BYTES)
    expect(clean.startsWith('a.bbb')).toBe(true)
  })

  it('trims dots that a cut leaves at the end', () => {
    const clean = sanitizeName(`${'a'.repeat(MAX_NAME_BYTES - 1)}.${'b'.repeat(40)}`)
    expect(clean.endsWith('.')).toBe(false)
    expect(bytes(clean)).toBeLessThanOrEqual(MAX_NAME_BYTES)
  })

  it('handles a lone surrogate in the input', () => {
    expect(sanitizeName('a\ud800b.txt').isWellFormed()).toBe(true)
  })
})

describe('withSuffix', () => {
  it.each([
    ['a.txt', 1, 'a (1).txt'],
    ['archive.tar.gz', 2, 'archive.tar (2).gz'],
    ['noext', 3, 'noext (3)'],
    ['.bashrc', 1, '.bashrc (1)'],
    ['name.', 1, 'name. (1)'],
  ])('%j with %i', (name, n, expected) => {
    expect(withSuffix(name, n)).toBe(expected)
  })
})
