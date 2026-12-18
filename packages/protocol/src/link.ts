export const MAX_URL = 2048

// Returns the serialized form of an http or https link without credentials, or undefined.
// Callers open this form, never the text they were given.
export function parseLink(text: string): string | undefined {
  if (text.length > MAX_URL || !URL.canParse(text)) return undefined
  const url = new URL(text)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username !== '' || url.password !== '') return undefined
  return url.href.length <= MAX_URL ? url.href : undefined
}
