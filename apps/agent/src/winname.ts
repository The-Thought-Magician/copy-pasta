export const MAX_NAME_BYTES = 150

const UNSAFE = /[\p{Cc}\\/<>:"|?*\p{Cf}\p{Zl}\p{Zp}]/gu
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/i
const EXTENSION = /^(.+?)(\.[^.]{1,20})$/su

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8')

function cut(text: string, limit: number): string {
  let out = ''
  let used = 0
  for (const character of text) {
    used += bytes(character)
    if (used > limit) break
    out += character
  }
  return out
}

export function sanitizeName(name: string): string {
  let clean = name.toWellFormed().replace(UNSAFE, '_')
  if (bytes(clean) > MAX_NAME_BYTES) {
    const [, stem = clean, extension = ''] = EXTENSION.exec(clean) ?? []
    clean = cut(stem, MAX_NAME_BYTES - bytes(extension)) + extension
  }
  clean = clean.replace(/[. ]+$/, '')
  if (clean === '') clean = 'file'
  return RESERVED.test(clean) ? `_${clean}` : clean
}

export function withSuffix(name: string, n: number): string {
  const [, stem = name, extension = ''] = EXTENSION.exec(name) ?? []
  return `${stem} (${n})${extension}`
}
