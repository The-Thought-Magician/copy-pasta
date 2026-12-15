export type Logger = (event: string, fields?: Record<string, string | number | boolean>) => void

const PLAIN = /^[\w.:@/+-]+$/

export function makeLogger(write: (line: string) => void): Logger {
  return (event, fields = {}) => {
    const parts = Object.entries(fields).map(([key, value]) => {
      const text = String(value)
      return `${key}=${PLAIN.test(text) ? text : JSON.stringify(text)}`
    })
    write([event, ...parts].join(' '))
  }
}

export function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown'
  const code = (error as NodeJS.ErrnoException).code
  return typeof code === 'string' ? code : error.name
}
