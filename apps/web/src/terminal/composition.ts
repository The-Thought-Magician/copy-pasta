export type Composer = {
  takeNext(on: boolean): void
  settle(): void
}

const TEXT_INPUT = new Set(['insertText', 'insertCompositionText'])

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
  let start = 0

  // Blur makes the keyboard end its composition; the value is cleared after it because Chrome commits the text on blur.
  // Both happen in one task so the keyboard stays open.
  function reset() {
    textarea.blur()
    textarea.focus({ preventScroll: true })
    textarea.value = ''
  }

  function take(event: InputEvent, data: string) {
    armed = false
    event.stopPropagation()
    // insertCompositionText cannot be canceled, so its text is cleared once the input event has passed.
    if (event.cancelable) event.preventDefault()
    else taking = true
    const [first = '', ...rest] = data
    send(first)
    if (rest.length > 0) send(rest.join(''))
  }

  container.addEventListener(
    'compositionstart',
    () => {
      composing = true
      start = textarea.value.length
    },
    true,
  )
  container.addEventListener(
    'compositionend',
    () => {
      composing = false
    },
    true,
  )
  container.addEventListener(
    'beforeinput',
    (event) => {
      const { data, inputType } = event as InputEvent
      if (armed && data && TEXT_INPUT.has(inputType)) take(event as InputEvent, data)
    },
    true,
  )
  container.addEventListener(
    'input',
    (event) => {
      if (!taking) return
      taking = false
      event.stopPropagation()
      reset()
    },
    true,
  )

  return {
    takeNext(on) {
      armed = on
    },
    settle() {
      if (!composing) return
      const word = textarea.value.slice(start)
      if (word) send(word)
      reset()
    },
  }
}
