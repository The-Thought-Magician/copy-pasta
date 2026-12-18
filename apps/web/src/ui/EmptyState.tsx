type Props = {
  // What is missing, in a few words.
  title: string
  // Why it is empty.
  text?: string
  // What to do next.
  next?: string
}

// A list with nothing in it says why, and what to do about it.
export function EmptyState({ title, text, next }: Props) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {text && <p className="empty-text">{text}</p>}
      {next && <p className="empty-text">{next}</p>}
    </div>
  )
}
