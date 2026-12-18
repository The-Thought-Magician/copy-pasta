import { describe, expect, it } from 'vitest'
import { asKey, diffInput, MARK, readField } from './typing.ts'

describe('what changed in the field', () => {
  it('types what was added', () => {
    expect(diffInput('', 'ab')).toEqual({ backspaces: 0, text: 'ab' })
    expect(diffInput('ab', 'abc')).toEqual({ backspaces: 0, text: 'c' })
  })

  it('deletes what was removed', () => {
    expect(diffInput('abc', 'a')).toEqual({ backspaces: 2, text: '' })
  })

  it('deletes and types again when a word was replaced', () => {
    expect(diffInput('teh', 'the')).toEqual({ backspaces: 2, text: 'he' })
  })

  it('counts a character outside the basic plane once', () => {
    expect(diffInput('a🎉', 'a')).toEqual({ backspaces: 1, text: '' })
    expect(diffInput('', '🎉')).toEqual({ backspaces: 0, text: '🎉' })
  })

  it('is nothing when nothing changed', () => {
    expect(diffInput('abc', 'abc')).toEqual({ backspaces: 0, text: '' })
  })
})

describe('reading the field', () => {
  it('takes the marker off the front', () => {
    expect(readField(`${MARK}hello`)).toEqual({ body: 'hello', marker: true })
    expect(readField(MARK)).toEqual({ body: '', marker: true })
  })

  it('finds the marker wherever the keyboard put its text', () => {
    expect(readField(`hello${MARK}`)).toEqual({ body: 'hello', marker: true })
    expect(readField(`he${MARK}llo`)).toEqual({ body: 'hello', marker: true })
  })

  it('says when the marker was deleted', () => {
    expect(readField('hello')).toEqual({ body: 'hello', marker: false })
    expect(readField('')).toEqual({ body: '', marker: false })
  })
})

describe('a key from a character', () => {
  it('is a lower case letter or a digit', () => {
    expect(asKey('A')).toBe('a')
    expect(asKey('z')).toBe('z')
    expect(asKey('7')).toBe('7')
  })

  it('is nothing for anything else', () => {
    expect(asKey('é')).toBeUndefined()
    expect(asKey('ab')).toBeUndefined()
    expect(asKey(' ')).toBeUndefined()
    expect(asKey('')).toBeUndefined()
  })
})
