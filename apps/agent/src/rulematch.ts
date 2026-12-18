import { posix } from 'node:path'
import { BASH_UNSAFE, PATH_TOOLS, type Rule } from '@copy-pasta/protocol'

// What a hook was asked about, cut down to what a rule can look at.
export type Call = {
  tool: string
  command?: string | undefined
  path?: string | undefined
  cwd?: string | undefined
}

export type Fs = {
  home: string
  // The real path of something that exists; throws when it does not.
  realpath(path: string): string
}

// For a laptop that is not given a file system: no link is followed.
export const PLAIN_FS: Fs = { home: '/', realpath: (path) => path }

// The real path of a place that may not exist yet: the nearest folder above it that does, with the rest put back.
export function realish(path: string, fs: Fs): string {
  const rest: string[] = []
  let at = path
  for (;;) {
    try {
      return posix.join(fs.realpath(at), ...rest)
    } catch {
      const up = posix.dirname(at)
      if (up === at) return path
      rest.unshift(posix.basename(at))
      at = up
    }
  }
}

function expand(prefix: string, fs: Fs): string {
  return prefix === '~' || prefix.startsWith('~/') ? fs.home + prefix.slice(1) : prefix
}

function pathOk(rule: Rule & { prefix: string }, call: Call, fs: Fs): boolean {
  const given = call.path ?? (call.tool === 'Grep' || call.tool === 'Glob' ? call.cwd : undefined)
  if (given === undefined || given === '') return false
  const cwd = call.cwd !== undefined && posix.isAbsolute(call.cwd) ? call.cwd : undefined
  if (!posix.isAbsolute(given) && cwd === undefined) return false
  // Resolving first takes out `..`; the real path then takes out links.
  const target = realish(posix.resolve(cwd ?? '/', given), fs)
  const base = realish(posix.resolve(expand(rule.prefix, fs)), fs)
  if (base === '/') return false
  return target === base || target.startsWith(`${base}/`)
}

function bashOk(prefix: string | undefined, call: Call): boolean {
  const { command } = call
  if (command === undefined || BASH_UNSAFE.test(command)) return false
  if (prefix === undefined) return true
  if (!command.startsWith(prefix)) return false
  const next = command.charAt(prefix.length)
  return next === '' || next === ' ' || next === '\t'
}

export function matchRule(rule: Rule, call: Call, fs: Fs): boolean {
  if (rule.tool !== call.tool) return false
  if (rule.tool === 'Bash') return bashOk(rule.prefix, call)
  if (rule.prefix === undefined) return true
  if (!(PATH_TOOLS as readonly string[]).includes(rule.tool)) return false
  return pathOk({ ...rule, prefix: rule.prefix }, call, fs)
}
