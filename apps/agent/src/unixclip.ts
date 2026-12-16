import type { Clipboard } from './clipboard.ts'
import type { Run } from './run.ts'

const TIMEOUT_MS = 20_000
const WL_TYPE = ['--type', 'text/plain;charset=utf-8']
// What the tools print when the clipboard holds no text.
const EMPTY = /nothing is copied|no selection|no suitable type|target .* not available/i

type Tools = {
  read: { file: string; args: string[] }
  write(text: string, secret: boolean): Promise<{ file: string; args: string[]; quiet: boolean }>
}

function noDisplay(): Error {
  return Object.assign(new Error('no display for the clipboard'), { code: 'NO_DISPLAY' })
}

export function createUnixClipboard(
  run: Run,
  os: 'linux' | 'darwin',
  env: NodeJS.ProcessEnv,
): Clipboard {
  const utf8 = { ...env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' }
  let sensitive: Promise<boolean> | undefined
  const supportsSensitive = () => {
    sensitive ??= run('wl-copy', ['--help'], { env, timeoutMs: TIMEOUT_MS }).then((help) =>
      `${help.stdout}${help.stderr}`.includes('--sensitive'),
    )
    return sensitive
  }

  const mac: Tools = {
    read: { file: 'pbpaste', args: [] },
    write: async () => ({ file: 'pbcopy', args: [], quiet: false }),
  }
  const wayland: Tools = {
    read: { file: 'wl-paste', args: ['--no-newline', '--type', 'text'] },
    async write(text, secret) {
      const args = text === '' ? ['--clear'] : WL_TYPE
      const hint = secret && text !== '' && (await supportsSensitive())
      return { file: 'wl-copy', args: hint ? ['--sensitive', ...args] : args, quiet: true }
    },
  }
  const x11: Tools = {
    read: { file: 'xclip', args: ['-selection', 'clipboard', '-out'] },
    write: async () => ({ file: 'xclip', args: ['-selection', 'clipboard', '-in'], quiet: true }),
  }

  function tools(): Tools {
    if (os === 'darwin') return mac
    if (env.WAYLAND_DISPLAY) return wayland
    if (env.DISPLAY) return x11
    throw noDisplay()
  }

  return {
    async get() {
      const { read } = tools()
      const result = await run(read.file, read.args, {
        env: os === 'darwin' ? utf8 : env,
        timeoutMs: TIMEOUT_MS,
      })
      if (result.code !== 0) {
        if (result.stdout === '' && EMPTY.test(result.stderr)) return { text: '', secret: false }
        throw new Error('clipboard read failed')
      }
      return { text: result.stdout, secret: false }
    },
    async set(text, secret) {
      const { write } = tools()
      const { file, args, quiet } = await write(text, secret)
      const result = await run(file, args, {
        input: text === '' && file === 'wl-copy' ? undefined : text,
        env: os === 'darwin' ? utf8 : env,
        timeoutMs: TIMEOUT_MS,
        ...(quiet ? { quiet } : {}),
      })
      if (result.code !== 0) throw new Error('clipboard write failed')
    },
    async history() {
      return { state: 'unsupported', items: [] }
    },
    async historyItem() {
      return { status: 'gone' }
    },
  }
}
