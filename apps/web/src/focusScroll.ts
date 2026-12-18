// A field that gets focus is scrolled to if it is not fully in view; the scroll container's scroll-padding keeps room around it.
// The terminal and the screen picture manage their own scrolling.
const OWN_SCROLL = '.terminal, .screen, .desk-view'

export function keepFocusVisible(doc: Document): () => void {
  const onFocus = (event: FocusEvent) => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (!target.closest('.panel-area, .devices-screen') || target.closest(OWN_SCROLL)) return
    target.scrollIntoView({ block: 'nearest' })
  }
  doc.addEventListener('focusin', onFocus)
  return () => doc.removeEventListener('focusin', onFocus)
}
