// What a tap on a notification asks the app to do: show a terminal, show a permission question, or answer it.
// `laptop` is the tag of the laptop that sent the push; the app switches to it first.
export type Intent = { laptop?: string; term?: string; ask?: string; answer?: 'allow' | 'deny' }

const ID = /^[A-Za-z0-9_-]{22}$/
const TAG = /^[0-9a-f]{8}$/

function fromFields(fields: {
  laptop?: unknown
  term?: unknown
  ask?: unknown
  answer?: unknown
}): Intent | undefined {
  const intent: Intent = {}
  if (typeof fields.laptop === 'string' && TAG.test(fields.laptop)) intent.laptop = fields.laptop
  if (typeof fields.term === 'string' && ID.test(fields.term)) intent.term = fields.term
  if (typeof fields.ask === 'string' && ID.test(fields.ask)) {
    intent.ask = fields.ask
    // An answer means something only for a question.
    if (fields.answer === 'allow' || fields.answer === 'deny') intent.answer = fields.answer
  }
  return intent.laptop || intent.term || intent.ask ? intent : undefined
}

export function intentFromUrl(search: string): Intent | undefined {
  const params = new URLSearchParams(search)
  return fromFields({
    laptop: params.get('laptop'),
    term: params.get('term'),
    ask: params.get('ask'),
    answer: params.get('answer'),
  })
}

export function intentFromMessage(data: unknown): Intent | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const message = data as { copypasta?: unknown; intent?: unknown }
  if (message.copypasta !== 'open' || typeof message.intent !== 'object' || !message.intent) {
    return undefined
  }
  return fromFields(message.intent)
}

// The app was opened by a tap: take the request out of the address, so that a reload does not repeat it.
export function takeIntent(
  location: { pathname: string; search: string; hash: string },
  history: { replaceState(state: null, title: string, url: string): void },
): Intent | undefined {
  const intent = intentFromUrl(location.search)
  if (!intent) return undefined
  const params = new URLSearchParams(location.search)
  for (const name of ['laptop', 'term', 'ask', 'answer']) params.delete(name)
  const rest = params.toString()
  history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash)
  return intent
}

export type IntentStore = {
  get(): Intent | undefined
  set(intent: Intent): void
  // Removes what was handled; the other part stays for whoever handles it.
  done(part: 'laptop' | 'term' | 'ask'): void
  subscribe(listener: () => void): () => void
}

export function createIntentStore(initial?: Intent): IntentStore {
  let current = initial
  const listeners = new Set<() => void>()
  const change = (next: Intent | undefined) => {
    current = next
    for (const listener of listeners) listener()
  }
  return {
    get: () => current,
    set: (intent) => change(intent),
    done(part) {
      if (!current) return
      const { laptop, term, ask, answer } = current
      const keep = laptop ? { laptop } : {}
      const next: Intent =
        part === 'laptop'
          ? { ...(term ? { term } : {}), ...(ask ? { ask } : {}), ...(answer ? { answer } : {}) }
          : part === 'term'
            ? { ...keep, ...(ask ? { ask } : {}), ...(answer ? { answer } : {}) }
            : { ...keep, ...(term ? { term } : {}) }
      change(next.laptop || next.term || next.ask ? next : undefined)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
