import { describe, expect, it, vi } from 'vitest'
import { createIntentStore, intentFromMessage, intentFromUrl, takeIntent } from './intent.ts'

const A = 'AAAAAAAAAAAAAAAAAAAAAA'
const B = 'BBBBBBBBBBBBBBBBBBBBBB'

describe('intentFromUrl', () => {
  it('reads a terminal, a question and an answer', () => {
    expect(intentFromUrl(`?term=${A}`)).toEqual({ term: A })
    expect(intentFromUrl(`?ask=${B}&answer=allow&term=${A}`)).toEqual({
      term: A,
      ask: B,
      answer: 'allow',
    })
    expect(intentFromUrl(`?ask=${B}&answer=deny`)).toEqual({ ask: B, answer: 'deny' })
  })

  it('ignores an answer without a question and anything that is not an id', () => {
    expect(intentFromUrl(`?term=${A}&answer=allow`)).toEqual({ term: A })
    expect(intentFromUrl(`?ask=${B}&answer=maybe`)).toEqual({ ask: B })
    expect(intentFromUrl('?term=short&ask=<script>')).toBeUndefined()
    expect(intentFromUrl('?answer=allow')).toBeUndefined()
    expect(intentFromUrl('?laptop=ab12cd34')).toEqual({ laptop: 'ab12cd34' })
    expect(intentFromUrl(`?laptop=ab12cd34&term=${A}`)).toEqual({ laptop: 'ab12cd34', term: A })
    expect(intentFromUrl('?laptop=AB12CD34')).toBeUndefined()
    expect(intentFromUrl('?laptop=ab12cd3')).toBeUndefined()
    expect(intentFromUrl('')).toBeUndefined()
  })
})

describe('intentFromMessage', () => {
  it('reads what the service worker sent', () => {
    expect(intentFromMessage({ copypasta: 'open', intent: { ask: A, answer: 'allow' } })).toEqual({
      ask: A,
      answer: 'allow',
    })
  })

  it('ignores any other message', () => {
    for (const data of [
      null,
      'open',
      {},
      { copypasta: 'close', intent: { term: A } },
      { copypasta: 'open' },
      { copypasta: 'open', intent: null },
      { copypasta: 'open', intent: { term: 'x' } },
    ]) {
      expect(intentFromMessage(data)).toBeUndefined()
    }
  })
})

describe('takeIntent', () => {
  it('takes it out of the address and keeps the rest', () => {
    const replaceState = vi.fn()
    const intent = takeIntent(
      { pathname: '/', search: `?term=${A}&x=1`, hash: '#h' },
      { replaceState },
    )
    expect(intent).toEqual({ term: A })
    expect(replaceState).toHaveBeenCalledWith(null, '', '/?x=1#h')
  })

  it('leaves a plain address', () => {
    const replaceState = vi.fn()
    expect(takeIntent({ pathname: '/', search: `?ask=${A}`, hash: '' }, { replaceState })).toEqual({
      ask: A,
    })
    expect(replaceState).toHaveBeenCalledWith(null, '', '/')
    replaceState.mockClear()
    expect(
      takeIntent({ pathname: '/', search: '?x=1', hash: '' }, { replaceState }),
    ).toBeUndefined()
    expect(replaceState).not.toHaveBeenCalled()
  })
})

describe('intent store', () => {
  it('holds an intent and tells listeners', () => {
    const store = createIntentStore()
    const seen = vi.fn()
    const off = store.subscribe(seen)
    expect(store.get()).toBeUndefined()
    store.set({ term: A })
    expect(store.get()).toEqual({ term: A })
    expect(seen).toHaveBeenCalledTimes(1)
    off()
    store.set({ ask: B })
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('removes the laptop tag and keeps the rest, and the other parts keep the tag', () => {
    const store = createIntentStore({ laptop: 'ab12cd34', term: A, ask: B, answer: 'allow' })
    store.done('term')
    expect(store.get()).toEqual({ laptop: 'ab12cd34', ask: B, answer: 'allow' })
    store.done('laptop')
    expect(store.get()).toEqual({ ask: B, answer: 'allow' })
    const tagged = createIntentStore({ laptop: 'ab12cd34', term: A })
    tagged.done('ask')
    expect(tagged.get()).toEqual({ laptop: 'ab12cd34', term: A })
    tagged.done('laptop')
    tagged.done('term')
    expect(tagged.get()).toBeUndefined()
    const alone = createIntentStore({ laptop: 'ab12cd34' })
    alone.done('laptop')
    expect(alone.get()).toBeUndefined()
  })

  it('removes the part that was handled and keeps the other', () => {
    const store = createIntentStore({ term: A, ask: B, answer: 'deny' })
    store.done('term')
    expect(store.get()).toEqual({ ask: B, answer: 'deny' })
    store.done('ask')
    expect(store.get()).toBeUndefined()
    store.done('ask')
    const both = createIntentStore({ term: A, ask: B })
    both.done('ask')
    expect(both.get()).toEqual({ term: A })
    both.done('term')
    expect(both.get()).toBeUndefined()
  })
})
