import { useCallback } from 'react'

type Props = {
  text: string
  copied: number | undefined
  problem: string | undefined
  onCopyAll(): void
  onBack(): void
}

// The terminal's text as plain page text, so the phone's own selection handles work on it.
export function TerminalText({ text, copied, problem, onCopyAll, onBack }: Props) {
  // The text is fixed while this is on screen, so it starts at the newest line once.
  const toEnd = useCallback((element: HTMLElement | null) => {
    if (element) element.scrollTop = element.scrollHeight
  }, [])

  return (
    <div className="term-text-view">
      <div className="row">
        <button type="button" className="btn" onClick={onCopyAll}>
          Copy all
        </button>
        <button type="button" className="btn" onClick={onBack}>
          Back
        </button>
      </div>
      {problem && <p role="alert">{problem}</p>}
      {copied !== undefined && <p role="status">Copied {copied} characters.</p>}
      <section ref={toEnd} className="term-text" aria-label="Terminal text">
        <pre>{text === '' ? 'There is no text in this terminal yet.' : text}</pre>
      </section>
    </div>
  )
}
