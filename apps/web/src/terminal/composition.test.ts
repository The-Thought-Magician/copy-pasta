import { afterEach, describe, expect, it } from 'vitest'
import { watchComposition } from './composition.ts'

afterEach(() => document.body.replaceChildren())

function setup() {
  const container = document.createElement('div')
  const textarea = document.createElement('textarea')
  container.append(textarea)
  document.body.append(container)
  textarea.focus()
  const sent: string[] = []
  const reached: string[] = []
  for (const name of ['compositionupdate', 'beforeinput', 'input'])
    textarea.addEventListener(name, () => reached.push(name))
  const focusLog: string[] = []
  for (const name of ['blur', 'focus']) textarea.addEventListener(name, () => focusLog.push(name))
  const composer = watchComposition(container, textarea, (text) => sent.push(text))
  return { textarea, sent, reached, focusLog, composer }
}

type Field = ReturnType<typeof setup>['textarea']

function composition(type: string, data: string) {
  return new CompositionEvent(type, { data, bubbles: true })
}

// Chrome: keydown 229, compositionstart, compositionupdate, beforeinput (not cancelable), input.
function keyboardComposes(textarea: Field, composing: string, started = true) {
  textarea.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 229, bubbles: true }))
  if (started) textarea.dispatchEvent(composition('compositionstart', ''))
  textarea.dispatchEvent(composition('compositionupdate', composing))
  textarea.dispatchEvent(
    new InputEvent('beforeinput', {
      inputType: 'insertCompositionText',
      data: composing,
      bubbles: true,
    }),
  )
  textarea.value = composing
  textarea.dispatchEvent(
    new InputEvent('input', { inputType: 'insertCompositionText', data: composing, bubbles: true }),
  )
}

function keyboardInserts(textarea: Field, data: string): InputEvent {
  textarea.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 229, bubbles: true }))
  const event = new InputEvent('beforeinput', {
    inputType: 'insertText',
    data,
    bubbles: true,
    cancelable: true,
  })
  textarea.dispatchEvent(event)
  return event
}

describe('a modifier is on and the keyboard composes', () => {
  it('takes the first letter at once, once, and hides the rest from xterm', () => {
    const { textarea, sent, reached, composer } = setup()
    composer.takeNext(true)
    keyboardComposes(textarea, 'd')
    expect(sent).toEqual(['d'])
    expect(reached).toEqual(['compositionupdate'])
    textarea.dispatchEvent(composition('compositionend', 'd'))
    expect(sent).toEqual(['d'])
  })

  it('ends the composition with blur and focus in one task, then clears the field', () => {
    const { textarea, focusLog, composer } = setup()
    composer.takeNext(true)
    keyboardComposes(textarea, 'd')
    expect(focusLog).toEqual(['blur', 'focus'])
    expect(textarea.value).toBe('')
    expect(document.activeElement).toBe(textarea)
  })

  it('takes only one character, so the next word starts clean', () => {
    const { textarea, sent, composer } = setup()
    composer.takeNext(true)
    keyboardComposes(textarea, 'd')
    textarea.dispatchEvent(composition('compositionend', 'd'))
    keyboardComposes(textarea, 'o')
    expect(sent).toEqual(['d'])
  })

  it('sends a longer first piece as its first character, then the rest', () => {
    const { textarea, sent, composer } = setup()
    composer.takeNext(true)
    keyboardComposes(textarea, 'dog')
    expect(sent).toEqual(['d', 'og'])
  })

  it('takes a keyboard that inserts without composing, and cancels the insertion', () => {
    const { textarea, sent, reached, focusLog, composer } = setup()
    composer.takeNext(true)
    const event = keyboardInserts(textarea, 'd')
    expect(sent).toEqual(['d'])
    expect(event.defaultPrevented).toBe(true)
    expect(reached).toEqual([])
    expect(focusLog).toEqual([])
  })

  it('ignores edits that add no text', () => {
    const { textarea, sent, reached, composer } = setup()
    composer.takeNext(true)
    textarea.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true }),
    )
    textarea.dispatchEvent(
      new InputEvent('beforeinput', {
        inputType: 'insertCompositionText',
        data: '',
        bubbles: true,
      }),
    )
    expect(sent).toEqual([])
    expect(reached).toEqual(['beforeinput', 'beforeinput'])
  })

  it('does nothing once the modifier is off again', () => {
    const { textarea, sent, reached, composer } = setup()
    composer.takeNext(true)
    composer.takeNext(false)
    keyboardComposes(textarea, 'd')
    expect(sent).toEqual([])
    expect(reached).toEqual(['compositionupdate', 'beforeinput', 'input'])
  })
})

describe('settle', () => {
  it('sends the word in progress once and ends the composition', () => {
    const { textarea, sent, focusLog, composer } = setup()
    keyboardComposes(textarea, 'dog')
    composer.settle()
    expect(sent).toEqual(['dog'])
    expect(focusLog).toEqual(['blur', 'focus'])
    expect(textarea.value).toBe('')
  })

  it('sends only the composition, not text that was in the field before it', () => {
    const { textarea, sent, composer } = setup()
    textarea.value = 'ab '
    keyboardComposes(textarea, 'c')
    textarea.value = 'ab c'
    composer.settle()
    expect(sent).toEqual(['c'])
  })

  it('ends an empty composition without sending anything', () => {
    const { textarea, sent, focusLog, composer } = setup()
    textarea.dispatchEvent(composition('compositionstart', ''))
    composer.settle()
    expect(sent).toEqual([])
    expect(focusLog).toEqual(['blur', 'focus'])
  })

  it('does nothing when no composition is in progress', () => {
    const { textarea, sent, focusLog, composer } = setup()
    keyboardComposes(textarea, 'dog')
    textarea.dispatchEvent(composition('compositionend', 'dog'))
    composer.settle()
    expect(sent).toEqual([])
    expect(focusLog).toEqual([])
  })

  it('leaves a composition that settle ended from being sent again by its own end', () => {
    const { textarea, sent, composer } = setup()
    keyboardComposes(textarea, 'dog')
    composer.settle()
    textarea.dispatchEvent(composition('compositionend', 'dog'))
    composer.settle()
    expect(sent).toEqual(['dog'])
  })
})
