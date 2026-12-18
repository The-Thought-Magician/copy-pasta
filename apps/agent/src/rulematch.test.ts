import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseRule, type Rule } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { type Call, type Fs, matchRule, PLAIN_FS, realish } from './rulematch.ts'

function rule(text: string): Rule {
  const parsed = parseRule(text)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.rule
}

// A laptop with one link: /home/me/code/app/link points at /home/me/.ssh.
const links: Record<string, string> = { '/home/me/code/app/link': '/home/me/.ssh' }
const fake: Fs = {
  home: '/home/me',
  realpath(path) {
    for (const [from, to] of Object.entries(links)) {
      if (path === from || path.startsWith(`${from}/`)) return to + path.slice(from.length)
    }
    if (path.includes('missing')) throw new Error('ENOENT')
    return path
  },
}
const allowed = (text: string, call: Call, fs = fake) => matchRule(rule(text), call, fs)

describe('a tool alone', () => {
  it('matches that tool, exactly', () => {
    expect(allowed('Read', { tool: 'Read' })).toBe(true)
    expect(allowed('Read', { tool: 'read' })).toBe(false)
    expect(allowed('Read', { tool: 'ReadX' })).toBe(false)
    expect(allowed('mcp__x', { tool: 'mcp__x' })).toBe(true)
  })

  it('does not give a tool without a path meaning to a prefix', () => {
    const odd: Rule = { tool: 'WebFetch', prefix: 'example.com' }
    expect(matchRule(odd, { tool: 'WebFetch' }, fake)).toBe(false)
  })
})

describe('Bash rules', () => {
  const run = (command: string | undefined, text = 'Bash: git status') =>
    allowed(text, { tool: 'Bash', command })

  it('match the prefix at a word boundary', () => {
    expect(run('git status')).toBe(true)
    expect(run('git status -s')).toBe(true)
    expect(run('git status\t-s')).toBe(true)
    expect(run('git statusx')).toBe(false)
    expect(run('git stat')).toBe(false)
    expect(run('xgit status')).toBe(false)
    expect(run(' git status')).toBe(false)
    expect(run('Git Status')).toBe(false)
    expect(run(undefined)).toBe(false)
  })

  it('never match a command that chains, redirects or substitutes', () => {
    for (const command of [
      'git status; rm -rf ~',
      'git status && x',
      'git status || x',
      'git status | sh',
      'git status & x',
      'git status `x`',
      'git status $(x)',
      'git status > ~/.bashrc',
      'git status < /etc/passwd',
      'git status\nrm -rf ~',
      'git status\r\nrm x',
      'git status (x)',
      'git status\0x',
    ]) {
      expect(run(command), command).toBe(false)
    }
  })

  it('with no prefix allow any command without those marks', () => {
    expect(run('ls -la', 'Bash')).toBe(true)
    expect(run('ls; rm x', 'Bash')).toBe(false)
    expect(run(undefined, 'Bash')).toBe(false)
  })
})

describe('path rules', () => {
  const edit = (path: string | undefined, text = 'Edit: ~/code/app', cwd?: string) =>
    allowed(text, { tool: 'Edit', path, cwd })

  it('match files inside the folder, `~` or not', () => {
    expect(edit('/home/me/code/app/src/a.ts')).toBe(true)
    expect(edit('/home/me/code/app')).toBe(true)
    expect(edit('/home/me/code/app/new/file.ts')).toBe(true)
    expect(edit('/home/me/code/app/x', 'Edit: /home/me/code/app')).toBe(true)
    expect(edit('/home/me/x', 'Edit: ~')).toBe(true)
  })

  it('do not match a sibling that starts the same', () => {
    expect(edit('/home/me/code/app2/a.ts')).toBe(false)
    expect(edit('/home/me/code/ap')).toBe(false)
    expect(edit('/home/me/code')).toBe(false)
  })

  it('do not follow .. out of the folder', () => {
    expect(edit('/home/me/code/app/../../.ssh/id')).toBe(false)
    expect(edit('../../.ssh/id', 'Edit: ~/code/app', '/home/me/code/app')).toBe(false)
    expect(edit('src/a.ts', 'Edit: ~/code/app', '/home/me/code/app')).toBe(true)
  })

  it('do not follow a link out of the folder', () => {
    expect(edit('/home/me/code/app/link/id_ed25519')).toBe(false)
    // A new file in a folder that does not exist yet is judged by its nearest real folder.
    expect(edit('/home/me/code/app/missing/deeper/a.ts')).toBe(true)
    // A rule on a link means the place it points at.
    expect(edit('/home/me/.ssh/id', 'Edit: ~/code/app/link')).toBe(true)
    expect(edit('/home/me/code/app/link/id', 'Edit: ~/code/app/link')).toBe(true)
  })

  it('match case exactly', () => {
    expect(edit('/home/me/Code/app/a.ts')).toBe(false)
  })

  it('need a place to look at', () => {
    expect(edit(undefined)).toBe(false)
    expect(edit('')).toBe(false)
    expect(edit('a.ts')).toBe(false)
    expect(edit('a.ts', 'Edit: ~/code/app', 'relative')).toBe(false)
  })

  it('use the working folder for Grep and Glob without a path', () => {
    const grep = (path: string | undefined, cwd: string | undefined) =>
      allowed('Grep: ~/code/app', { tool: 'Grep', path, cwd })
    expect(grep(undefined, '/home/me/code/app/src')).toBe(true)
    expect(grep(undefined, '/home/me')).toBe(false)
    expect(grep(undefined, undefined)).toBe(false)
    expect(grep('/home/me/code/app', '/home')).toBe(true)
    expect(allowed('Glob: /srv', { tool: 'Glob', cwd: '/srv/x' })).toBe(true)
    // Read has no search folder: a missing path is not the working folder.
    expect(allowed('Read: /srv', { tool: 'Read', cwd: '/srv/x' })).toBe(false)
  })

  it('never let a link to the root allow everything', () => {
    const root: Fs = { home: '/home/me', realpath: (path) => (path === '/x' ? '/' : path) }
    expect(allowed('Edit: /x', { tool: 'Edit', path: '/etc/passwd' }, root)).toBe(false)
  })
})

describe('realish', () => {
  it('follows nothing on a plain file system', () => {
    expect(realish('/a/b', PLAIN_FS)).toBe('/a/b')
  })

  it('puts the missing part back on the nearest real folder', () => {
    expect(realish('/home/me/missing/a/b', fake)).toBe('/home/me/missing/a/b')
    expect(realish('/home/me/code/app/link/missing/a', fake)).toBe('/home/me/.ssh/missing/a')
  })

  it('gives the path back when nothing exists', () => {
    const none: Fs = {
      home: '/h',
      realpath() {
        throw new Error('ENOENT')
      },
    }
    expect(realish('/a/b', none)).toBe('/a/b')
  })

  it('works on the real file system', async () => {
    const dir = realpathSync(await scratchDir())
    mkdirSync(join(dir, 'app'))
    mkdirSync(join(dir, 'secret'))
    writeFileSync(join(dir, 'secret', 'key'), 'x')
    symlinkSync(join(dir, 'secret'), join(dir, 'app', 'link'))
    const real: Fs = { home: dir, realpath: (path) => realpathSync(path) }
    const text = `Read: ${join(dir, 'app')}`
    expect(allowed(text, { tool: 'Read', path: join(dir, 'app', 'link', 'key') }, real)).toBe(false)
    expect(allowed(text, { tool: 'Read', path: join(dir, 'app', 'new.txt') }, real)).toBe(true)
    expect(allowed('Read: ~/app', { tool: 'Read', path: join(dir, 'app', 'new.txt') }, real)).toBe(
      true,
    )
  })
})
