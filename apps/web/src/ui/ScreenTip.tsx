type Props = { onClose(): void }

// Shown once, and again from the menu: what each gesture does.
export function ScreenTip({ onClose }: Props) {
  return (
    <section className="desk-tip" aria-label="How to use the screen">
      <ul>
        <li>Move: drag one finger</li>
        <li>Click: tap</li>
        <li>Right click: two-finger tap</li>
        <li>Scroll: two fingers</li>
        <li>Drag: double-tap and hold</li>
        <li>Zoom: pinch</li>
      </ul>
      <button type="button" className="btn primary" onClick={onClose}>
        Got it
      </button>
    </section>
  )
}
