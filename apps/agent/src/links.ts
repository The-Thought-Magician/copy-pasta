import type { Run } from './run.ts'

export type Links = { open(href: string): Promise<void> }

const SYSTEM32 = '/mnt/c/Windows/System32'
const TIMEOUT_MS = 15_000

// `href` comes from parseLink, so it is an http or https link without spaces or quotes.
// Nothing here goes through a shell: rundll32 and its URL handler get the link as one argument,
// and `cmd /c start` is avoided because it would read `&` in the link as a second command.
export function createWindowsLinks(run: Run): Links {
  return {
    async open(href) {
      const result = await run(`${SYSTEM32}/rundll32.exe`, ['url.dll,FileProtocolHandler', href], {
        cwd: '/mnt/c',
        timeoutMs: TIMEOUT_MS,
      })
      if (result.code !== 0) throw new Error('link could not be opened')
    },
  }
}

export function createUnixLinks(os: 'linux' | 'darwin', run: Run, env: NodeJS.ProcessEnv): Links {
  return {
    async open(href) {
      // xdg-open can leave the browser holding its output, so wait for the exit of xdg-open alone.
      const result = await run(os === 'linux' ? 'xdg-open' : 'open', [href], {
        env,
        quiet: os === 'linux',
        timeoutMs: TIMEOUT_MS,
      })
      if (result.code !== 0) throw new Error('link could not be opened')
    },
  }
}
