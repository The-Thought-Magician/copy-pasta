export type Composer = {
  takeNext(on: boolean): void
  settle(): void
  dispose(): void
}

const TEXT_INPUT = new Set(['insertText', 'insertCompositionText'])
// When nothing is composed the box holds this one space: no sent word for the keyboard to open again, and a
// character for Backspace to delete, which xterm sends as DEL.
const FILLER = ' '
// xterm reads the box in a timer of 0 ms after compositionend and after a keydown 229; the refill waits longer.
export const REFILL_MS = 30
// The keyboard sends a settled word again within this time, if at all.
export const REPEAT_MS = 1000
const REPEATS = 2

// An Android keyboard keeps letters in a composition until a space, Enter or blur, and xterm sends nothing until
// then. This takes the first character at once while a modifier is on, and can send a pending word on demand.
export function watchComposition(
  container: HTMLElement,
  textarea: HTMLTextAreaElement,
  send: (text: string) => void,
): Composer {
  let armed = false
  let composing = false
  let taking = false
  // An Android keyboard counts from an empty box when it opens, whatever the box holds, so a space there puts its first
  // word one place off. The space waits for the first text.
  let opening = true
  let held = false
  let start = 0
  let refill: ReturnType<typeof setTimeout> | undefined
  let forget: ReturnType<typeof setTimeout> | undefined
  let resent: { word: string; left: number } | undefined
  const stop = new AbortController()

  function listen(name: string, listener: (event: Event) => void) {
    container.addEventListener(name, listener, { capture: true, signal: stop.signal })
  }

  function refillSoon() {
    clearTimeout(refill)
    refill = setTimeout(() => {
      if (!opening && !composing && textarea.value !== FILLER) textarea.value = FILLER
    }, REFILL_MS)
  }

  function remember(word: string) {
    forgetWord()
    if ([...word].length < 2) return
    resent = { word, left: REPEATS }
    forget = setTimeout(forgetWord, REPEAT_MS)
  }

  function forgetWord() {
    clearTimeout(forget)
    resent = undefined
  }

  // What follows the settled word when the keyboard sends it whole again, or undefined for any other text.
  function repeated(data: string): string | undefined {
    if (!resent) return undefined
    const { word } = resent
    if (!data.startsWith(word)) {
      forgetWord()
      return undefined
    }
    resent.left -= 1
    if (resent.left === 0) forgetWord()
    return data.slice(word.length)
  }

  // Blur makes the keyboard end its composition; the value is cleared after it because Chrome commits the text on blur.
  // Both happen in one task so the keyboard stays open.
  // A composition that began after the filler keeps it, so xterm's pending comparison of the box sees no change and
  // its read of the composition finds nothing; one that began in an empty box is left empty, or xterm would read the filler.
  function reset(value = start > 0 ? FILLER : '') {
    textarea.blur()
    textarea.focus({ preventScroll: true })
    textarea.value = value
    refillSoon()
  }

  // insertCompositionText cannot be canceled, so its text is cleared once the input event has passed.
  function hide(event: InputEvent) {
    event.stopPropagation()
    if (event.cancelable) event.preventDefault()
    else taking = true
  }

  function take(event: InputEvent, data: string) {
    armed = false
    hide(event)
    const [first = '', ...rest] = data
    send(first)
    if (rest.length > 0) send(rest.join(''))
  }

  // A canceled insertion leaves xterm's keydown 229 check to compare the box with what it was, so it keeps its space.
  function drop(event: InputEvent, rest: string) {
    hide(event)
    if (rest) send(rest)
    if (event.cancelable) reset(FILLER)
  }

  listen('compositionstart', () => {
    clearTimeout(refill)
    composing = true
    start = textarea.value.length
  })
  listen('compositionend', () => {
    composing = false
    refillSoon()
  })
  listen('keydown', () => {
    clearTimeout(refill)
    held = textarea.value === FILLER
  })
  // Enter and Ctrl+C make xterm clear the box, and its pending check after keydown 229 would send that as DEL. This runs
  // after xterm's own listener on the same element.
  textarea.addEventListener(
    'keydown',
    () => {
      if (held && textarea.value === '') textarea.value = FILLER
    },
    { capture: true, signal: stop.signal },
  )
  listen('keyup', refillSoon)
  listen('blur', () => {
    opening = true
  })
  // A tap can open a hidden keyboard while the box already has focus.
  listen('pointerdown', () => {
    if (composing) return
    opening = true
    textarea.value = ''
  })
  listen('beforeinput', (event) => {
    clearTimeout(refill)
    const { data, inputType } = event as InputEvent
    if (!data || !TEXT_INPUT.has(inputType)) return
    if (armed) {
      forgetWord()
      take(event as InputEvent, data)
      return
    }
    const rest = repeated(data)
    if (rest !== undefined) drop(event as InputEvent, rest)
  })
  listen('input', (event) => {
    opening = false
    if (taking) {
      taking = false
      event.stopPropagation()
      reset()
    } else refillSoon()
  })

  return {
    takeNext(on) {
      armed = on
    },
    settle() {
      if (!composing) return
      const word = textarea.value.slice(start)
      if (word) send(word)
      reset()
      remember(word)
    },
    dispose() {
      stop.abort()
      clearTimeout(refill)
      forgetWord()
    },
  }
}
