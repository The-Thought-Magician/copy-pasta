import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Composer, REFILL_MS, REPEAT_MS, watchComposition } from './composition.ts'

const composers: Composer[] = []

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  for (const composer of composers.splice(0)) composer.dispose()
  vi.useRealTimers()
  document.body.replaceChildren()
})

// What xterm does with the box: it reads it in a timer after compositionend and after a keydown 229, and clears it on blur.
function xtermReads(textarea: HTMLTextAreaElement, laptop: string[]) {
  let composing = false
  let start = 0
  // Blur ends a composition in Chrome, then xterm clears the box.
  textarea.addEventListener('blur', () => {
    if (composing) textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    textarea.value = ''
  })
  textarea.addEventListener('compositionstart', () => {
    composing = true
    start = textarea.value.length
  })
  textarea.addEventListener('compositionend', () => {
    composing = false
    const from = start
    setTimeout(() => {
      const text = textarea.value.substring(from)
      if (text) laptop.push(text)
    }, 0)
  })
  textarea.addEventListener('keydown', (event) => {
    if (composing || event.keyCode !== 229) return
    const before = textarea.value
    setTimeout(() => {
      if (composing) return
      const after = textarea.value
      if (after.length > before.length) laptop.push(after.replace(before, ''))
      else if (after.length < before.length) laptop.push('\x7f')
      else if (after !== before) laptop.push(after)
    }, 0)
  })
}

function setup(withXterm = false) {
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
  composers.push(composer)
  if (withXterm) xtermReads(textarea, sent)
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

const FILLER = ' '

function key(textarea: Field, type: string, keyCode: number) {
  textarea.dispatchEvent(new KeyboardEvent(type, { keyCode, bubbles: true, cancelable: true }))
}

// An Android keyboard as Chrome shows it: keydown 229 first, then composition or insertion, keyup last.
function keyboard(textarea: Field) {
  let base: string | undefined
  textarea.addEventListener('compositionend', () => {
    base = undefined
  })
  const input = (type: string, inputType: string, data: string | null, cancelable = false) =>
    textarea.dispatchEvent(new InputEvent(type, { inputType, data, bubbles: true, cancelable }))
  const api = {
    compose(text: string) {
      key(textarea, 'keydown', 229)
      if (base === undefined) {
        base = textarea.value
        textarea.dispatchEvent(composition('compositionstart', ''))
      }
      textarea.dispatchEvent(composition('compositionupdate', text))
      input('beforeinput', 'insertCompositionText', text)
      textarea.value = base + text
      input('input', 'insertCompositionText', text)
      vi.advanceTimersByTime(0)
      key(textarea, 'keyup', 229)
    },
    end() {
      textarea.dispatchEvent(composition('compositionend', ''))
    },
    // The keyboard commits the word with a space, as Input.insertText does.
    commit(text: string) {
      key(textarea, 'keydown', 229)
      const composing = base !== undefined
      const before = base ?? textarea.value
      const event = new InputEvent('beforeinput', {
        inputType: 'insertText',
        data: text,
        bubbles: true,
        cancelable: true,
      })
      textarea.dispatchEvent(event)
      if (!event.defaultPrevented) textarea.value = before + text
      if (composing) api.end()
      input('input', 'insertText', text)
      vi.advanceTimersByTime(0)
      key(textarea, 'keyup', 229)
    },
    insert(text: string) {
      key(textarea, 'keydown', 229)
      const event = new InputEvent('beforeinput', {
        inputType: 'insertText',
        data: text,
        bubbles: true,
        cancelable: true,
      })
      textarea.dispatchEvent(event)
      if (!event.defaultPrevented) textarea.value += text
      input('input', 'insertText', text)
      vi.advanceTimersByTime(0)
      key(textarea, 'keyup', 229)
      return event
    },
    backspace() {
      key(textarea, 'keydown', 229)
      input('beforeinput', 'deleteContentBackward', null)
      textarea.value = textarea.value.slice(0, -1)
      input('input', 'deleteContentBackward', null)
      vi.advanceTimersByTime(0)
      key(textarea, 'keyup', 229)
    },
  }
  return api
}

// The box once the keyboard has typed something since it opened.
function focused(textarea: Field) {
  textarea.blur()
  textarea.focus()
  textarea.dispatchEvent(new InputEvent('input', { inputType: 'insertText', bubbles: true }))
  vi.advanceTimersByTime(REFILL_MS)
}

describe('the box while the keyboard opens', () => {
  it('stays empty until the first text, since the keyboard starts counting from an empty box', () => {
    const { textarea, sent } = setup(true)
    textarea.blur()
    textarea.focus()
    vi.advanceTimersByTime(REFILL_MS * 2)
    expect(textarea.value).toBe('')
    const keys = keyboard(textarea)
    keys.compose('copy')
    keys.commit('copy ')
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['copy '])
    expect(textarea.value).toBe(FILLER)
  })

  it('is still empty when the keyboard opens again after it closed in the middle of a word', () => {
    const { textarea } = setup(true)
    focused(textarea)
    keyboard(textarea).compose('copy')
    textarea.blur()
    vi.advanceTimersByTime(REFILL_MS * 2)
    textarea.focus()
    expect(textarea.value).toBe('')
  })

  it('is emptied by a tap on the terminal, which can open a hidden keyboard without a focus event', () => {
    const { textarea, sent } = setup(true)
    focused(textarea)
    textarea.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    vi.advanceTimersByTime(REFILL_MS * 2)
    expect(textarea.value).toBe('')
    expect(sent).toEqual([])
  })

  it('keeps a word in progress when the terminal is tapped', () => {
    const { textarea, sent, composer } = setup(true)
    focused(textarea)
    keyboard(textarea).compose('copy')
    textarea.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    composer.settle()
    expect(sent).toEqual(['copy'])
  })
})

describe('the box when nothing is being composed', () => {
  it('holds one space after the first text, and nothing is sent for it', () => {
    const { textarea, sent } = setup(true)
    textarea.value = ''
    focused(textarea)
    expect(textarea.value).toBe(FILLER)
    expect(sent).toEqual([])
  })

  it('is refilled after a word ended by a space, once xterm has read the word', () => {
    const { textarea, sent } = setup(true)
    focused(textarea)
    const keys = keyboard(textarea)
    keys.compose('copy')
    keys.commit('copy ')
    vi.advanceTimersByTime(REFILL_MS - 1)
    expect(sent).toEqual(['copy '])
    expect(textarea.value).toBe(' copy ')
    vi.advanceTimersByTime(1)
    expect(textarea.value).toBe(FILLER)
    expect(sent).toEqual(['copy '])
  })

  it('does not send the filler when the composition began with an empty box', () => {
    const { textarea, sent } = setup(true)
    textarea.value = ''
    const keys = keyboard(textarea)
    keys.compose('copy')
    keys.commit('copy ')
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['copy '])
    expect(textarea.value).toBe(FILLER)
  })

  it('is never written during a composition', () => {
    const { textarea } = setup(true)
    focused(textarea)
    const keys = keyboard(textarea)
    keys.compose('co')
    keys.compose('copy')
    vi.advanceTimersByTime(REFILL_MS * 10)
    expect(textarea.value).toBe(' copy')
  })

  it('is not refilled once a composition starts after the keydown that scheduled it', () => {
    const { textarea } = setup(true)
    focused(textarea)
    key(textarea, 'keyup', 229)
    textarea.dispatchEvent(composition('compositionstart', ''))
    textarea.value = ' c'
    vi.advanceTimersByTime(REFILL_MS * 2)
    expect(textarea.value).toBe(' c')
  })

  it('lets Backspace delete the filler, so xterm sends one DEL, and then refills', () => {
    const { textarea, sent } = setup(true)
    focused(textarea)
    keyboard(textarea).backspace()
    vi.advanceTimersByTime(0)
    expect(sent).toEqual(['\x7f'])
    vi.advanceTimersByTime(REFILL_MS)
    expect(textarea.value).toBe(FILLER)
    expect(sent).toEqual(['\x7f'])
  })

  it('sends each Backspace once when they are spaced further apart than the refill', () => {
    const { textarea, sent } = setup(true)
    focused(textarea)
    const keys = keyboard(textarea)
    for (let press = 0; press < 3; press += 1) {
      keys.backspace()
      vi.advanceTimersByTime(REFILL_MS)
    }
    expect(sent).toEqual(['\x7f', '\x7f', '\x7f'])
  })

  it('sends fast consecutive letters once each, with no false DEL', () => {
    const { textarea, sent } = setup(true)
    focused(textarea)
    const keys = keyboard(textarea)
    keys.insert('1')
    vi.advanceTimersByTime(REFILL_MS - 1)
    keys.insert('2')
    keys.insert('3')
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['1', '2', '3'])
    expect(textarea.value).toBe(FILLER)
  })

  it('does not let a refill land between a keydown and the change it announces', () => {
    const { textarea, sent } = setup(true)
    focused(textarea)
    const keys = keyboard(textarea)
    keys.insert('1')
    vi.advanceTimersByTime(REFILL_MS - 1)
    key(textarea, 'keydown', 229)
    vi.advanceTimersByTime(REFILL_MS)
    expect(textarea.value).toBe(' 1')
    expect(sent).toEqual(['1'])
    key(textarea, 'keyup', 229)
    vi.advanceTimersByTime(REFILL_MS)
    expect(textarea.value).toBe(FILLER)
    expect(sent).toEqual(['1'])
  })

  it('does not let a refill land between a beforeinput and its input', () => {
    const { textarea } = setup(true)
    focused(textarea)
    key(textarea, 'keyup', 229)
    textarea.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x' }))
    vi.advanceTimersByTime(REFILL_MS * 2)
    expect(textarea.value).toBe(FILLER)
    textarea.value = ' x'
    textarea.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: 'x' }))
    vi.advanceTimersByTime(REFILL_MS)
    expect(textarea.value).toBe(FILLER)
  })

  it('is refilled after Enter, which xterm clears the box for', () => {
    const { textarea } = setup(true)
    focused(textarea)
    key(textarea, 'keydown', 13)
    textarea.value = ''
    key(textarea, 'keyup', 13)
    vi.advanceTimersByTime(REFILL_MS)
    expect(textarea.value).toBe(FILLER)
  })

  it('is refilled after a word taken for Ctrl, and the word stays out of it', () => {
    const { textarea, sent, composer } = setup(true)
    focused(textarea)
    composer.takeNext(true)
    keyboard(textarea).compose('d')
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['d'])
    expect(textarea.value).toBe(FILLER)
  })

  it('stops writing once the terminal is disposed', () => {
    const { textarea, composer } = setup(true)
    focused(textarea)
    textarea.value = ''
    composer.dispose()
    textarea.blur()
    textarea.focus()
    vi.advanceTimersByTime(REFILL_MS * 2)
    expect(textarea.value).toBe('')
  })

  it('clears a refill already waiting when the terminal is disposed', () => {
    const { textarea, composer } = setup(true)
    textarea.value = ''
    textarea.blur()
    textarea.focus()
    composer.dispose()
    vi.advanceTimersByTime(REFILL_MS * 2)
    expect(textarea.value).toBe('')
  })
})

describe('settle with the filler in the box', () => {
  it('sends the word without the filler, and the end of the composition reads nothing', () => {
    const { textarea, sent, composer } = setup(true)
    focused(textarea)
    keyboard(textarea).compose('copy')
    composer.settle()
    expect(sent).toEqual(['copy'])
    expect(textarea.value).toBe(FILLER)
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['copy'])
    expect(textarea.value).toBe(FILLER)
  })
})

describe('a word the keyboard sends again after settle', () => {
  function settled(word = 'copy') {
    const context = setup(true)
    focused(context.textarea)
    const keys = keyboard(context.textarea)
    keys.compose(word)
    context.composer.settle()
    vi.advanceTimersByTime(REFILL_MS)
    return { ...context, keys }
  }

  it('is dropped when it comes whole in one step, and the field is reset', () => {
    const { textarea, sent, reached, focusLog, keys } = settled()
    reached.length = 0
    focusLog.length = 0
    keys.compose('copy')
    expect(sent).toEqual(['copy'])
    expect(reached).toEqual(['compositionupdate'])
    expect(focusLog).toEqual(['blur', 'focus'])
    expect(textarea.value).toBe(FILLER)
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['copy'])
    expect(textarea.value).toBe(FILLER)
  })

  it('is dropped when the keyboard inserts it, and the insertion is canceled', () => {
    const { textarea, sent, focusLog, keys } = settled()
    focusLog.length = 0
    const event = keys.insert('copy')
    vi.advanceTimersByTime(REFILL_MS)
    expect(event.defaultPrevented).toBe(true)
    expect(sent).toEqual(['copy'])
    expect(focusLog).toEqual(['blur', 'focus'])
    expect(textarea.value).toBe(FILLER)
  })

  it('is dropped at most twice', () => {
    const { sent, reached, keys } = settled()
    for (let again = 0; again < 2; again += 1) {
      keys.compose('copy')
      vi.advanceTimersByTime(REFILL_MS)
    }
    expect(sent).toEqual(['copy'])
    reached.length = 0
    keys.compose('copy')
    expect(reached).toEqual(['compositionupdate', 'beforeinput', 'input'])
  })

  it('sends only the new letters when the user goes on with it', () => {
    const { sent, keys } = settled()
    keys.compose('copy')
    vi.advanceTimersByTime(REFILL_MS)
    keys.compose('copyp')
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['copy', 'p'])
  })

  it('sends only the space when the keyboard commits it with a space', () => {
    const { sent, keys } = settled()
    keys.commit('copy ')
    expect(sent).toEqual(['copy', ' '])
  })

  it('is not dropped when the same word is typed again letter by letter', () => {
    const { sent, reached, keys } = settled()
    reached.length = 0
    for (const text of ['c', 'co', 'cop', 'copy']) keys.compose(text)
    expect(reached.filter((name) => name === 'input')).toHaveLength(4)
    keys.commit('copy ')
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['copy', 'copy '])
  })

  it('is not dropped once other text came first', () => {
    const { sent, keys } = settled()
    keys.compose('x')
    keys.end()
    vi.advanceTimersByTime(REFILL_MS)
    keys.compose('copy')
    keys.commit('copy ')
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['copy', 'x', 'copy '])
  })

  it('is not dropped after a second', () => {
    const { sent, keys } = settled()
    vi.advanceTimersByTime(REPEAT_MS)
    keys.commit('copy ')
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['copy', 'copy '])
  })

  it('is not dropped when the word sent was one character', () => {
    const { sent, keys } = settled('a')
    keys.commit('a ')
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['a', 'a '])
  })

  it('yields to a modifier that is on', () => {
    const { sent, composer, keys } = settled()
    composer.takeNext(true)
    keys.compose('copy')
    expect(sent).toEqual(['copy', 'c', 'opy'])
  })

  it('is forgotten after a take, so the next word is not cut', () => {
    const { sent, composer, keys } = settled()
    composer.takeNext(true)
    keys.compose('d')
    vi.advanceTimersByTime(REFILL_MS)
    keys.commit('copy ')
    vi.advanceTimersByTime(REFILL_MS)
    expect(sent).toEqual(['copy', 'd', 'copy '])
  })

  it('is forgotten when settle sends a new word', () => {
    const { sent, composer, keys } = settled()
    keys.compose('go')
    composer.settle()
    vi.advanceTimersByTime(REFILL_MS)
    keys.commit('copy ')
    expect(sent).toEqual(['copy', 'go', 'copy '])
  })
})
