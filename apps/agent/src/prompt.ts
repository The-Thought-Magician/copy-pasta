import type { Readable } from 'node:stream'

export type RawInput = Readable & { setRawMode(flag: boolean): unknown }

/** Reads one line from a terminal without echoing it; undefined on Ctrl-C, Ctrl-D or end of input. */
export function readHidden(
  input: RawInput,
  write: (text: string) => void,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let typed = ''
    const finish = (result: string | undefined) => {
      input.off('data', onData)
      input.off('end', onEnd)
      input.setRawMode(false)
      input.pause()
      resolve(result)
    }
    const onEnd = () => finish(undefined)
    const onData = (chunk: Buffer) => {
      for (const key of chunk.toString('utf8')) {
        if (key === '\r' || key === '\n') {
          write('\n')
          return finish(typed)
        }
        if (key === '\x03' || key === '\x04') return finish(undefined)
        if (key === '\x7f' || key === '\b') typed = typed.slice(0, -1)
        else typed += key
      }
    }
    input.setRawMode(true)
    input.on('data', onData)
    input.on('end', onEnd)
    input.resume()
  })
}
