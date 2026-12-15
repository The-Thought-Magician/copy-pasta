import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'

export function readLine(input: Readable): Promise<string | undefined> {
  return new Promise((resolve) => {
    const lines = createInterface({ input })
    lines.once('close', () => resolve(undefined))
    lines.once('line', (line) => {
      resolve(line)
      lines.close()
    })
  })
}
