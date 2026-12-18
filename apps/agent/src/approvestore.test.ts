import { chmod, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_APPROVAL_HISTORY, MAX_RULES } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import {
  type HistoryEntry,
  memoryHistoryStore,
  memoryRuleStore,
  openHistoryStore,
  openRuleStore,
} from './approvestore.ts'

const entry = (at: number): HistoryEntry => ({
  at,
  tool: 'Bash',
  label: 'zsh 1',
  allow: true,
  by: 'My Pixel',
})

describe('the default rules', () => {
  it('add, change and remove, in order', async () => {
    const store = memoryRuleStore()
    expect(store.list()).toEqual([])
    expect(await store.set('Read')).toBe(true)
    expect(await store.set('Bash: git status')).toBe(true)
    expect(await store.set('Read')).toBe(true)
    expect(store.list()).toEqual(['Read', 'Bash: git status'])
    expect(await store.set('Grep', 'Read')).toBe(true)
    expect(store.list()).toEqual(['Grep', 'Bash: git status'])
    expect(await store.set('Grep', 'Grep')).toBe(true)
    expect(await store.set('Edit', 'Nothing')).toBe(false)
    // Changing a rule into one that is already there leaves one.
    expect(await store.set('Bash: git status', 'Grep')).toBe(true)
    expect(store.list()).toEqual(['Bash: git status'])
    expect(await store.remove('Nothing')).toBe(false)
    expect(await store.remove('Bash: git status')).toBe(true)
    expect(store.list()).toEqual([])
  })

  it('stop at the most rules, but still allow a change', async () => {
    const store = memoryRuleStore()
    for (let n = 0; n < MAX_RULES; n++) await store.set(`T${n}`)
    expect(await store.set('More')).toBe(false)
    expect(await store.set('More', 'T0')).toBe(true)
  })

  it('are kept in a file only the owner reads, and come back', async () => {
    const dir = await scratchDir()
    const store = await openRuleStore(dir)
    await Promise.all([store.set('Read'), store.set('Bash: ls')])
    const path = join(dir, 'approve-rules.json')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ rules: ['Read', 'Bash: ls'] })
    expect((await openRuleStore(dir)).list()).toEqual(['Read', 'Bash: ls'])
  })

  it('leave out a hand-edited rule that is not valid', async () => {
    const dir = await scratchDir()
    const path = join(dir, 'approve-rules.json')
    await writeFile(path, JSON.stringify({ rules: ['Read', 'Bash: a; b', 'Edit: ~/x/'] }), {
      mode: 0o600,
    })
    expect((await openRuleStore(dir)).list()).toEqual(['Read', 'Edit: ~/x'])
  })

  it('refuse a file others can read or that is not a list of rules', async () => {
    const dir = await scratchDir()
    const path = join(dir, 'approve-rules.json')
    await writeFile(path, '{"rules":[]}', { mode: 0o600 })
    await chmod(path, 0o644)
    await expect(openRuleStore(dir)).rejects.toThrow()
    await chmod(path, 0o600)
    await writeFile(path, '{"rules":"Read"}')
    await expect(openRuleStore(dir)).rejects.toThrow()
  })

  it('keep the old list when a write fails', async () => {
    const dir = await scratchDir()
    const store = await openRuleStore(dir)
    await store.set('Read')
    await rm(dir, { recursive: true, force: true })
    await expect(store.set('Write')).rejects.toThrow()
    await expect(store.remove('Read')).rejects.toThrow()
    expect(store.list()).toEqual(['Read'])
  })
})

describe('the history', () => {
  it('keeps the last answers only', async () => {
    const store = memoryHistoryStore()
    for (let at = 1; at <= MAX_APPROVAL_HISTORY + 5; at++) await store.add(entry(at))
    const list = store.list()
    expect(list).toHaveLength(MAX_APPROVAL_HISTORY)
    expect(list[0]?.at).toBe(6)
    expect(list.at(-1)?.at).toBe(MAX_APPROVAL_HISTORY + 5)
  })

  it('has no field for a command or a path', async () => {
    const dir = await scratchDir()
    const store = await openHistoryStore(dir)
    await store.add({ ...entry(1), command: 'rm -rf ~', path: '/home/me/.ssh' } as HistoryEntry)
    const text = await readFile(join(dir, 'approve-history.json'), 'utf8')
    expect(text).not.toContain('rm -rf')
    expect(text).not.toContain('.ssh')
  })

  it('is kept in a private file and comes back', async () => {
    const dir = await scratchDir()
    const store = await openHistoryStore(dir)
    await store.add(entry(1))
    await store.add(entry(2))
    expect((await stat(join(dir, 'approve-history.json'))).mode & 0o777).toBe(0o600)
    expect((await openHistoryStore(dir)).list().map((item) => item.at)).toEqual([1, 2])
  })

  it('refuses a file that has anything else in it', async () => {
    const dir = await scratchDir()
    await writeFile(
      join(dir, 'approve-history.json'),
      JSON.stringify({ history: [{ ...entry(1), command: 'ls' }] }),
      { mode: 0o600 },
    )
    await expect(openHistoryStore(dir)).rejects.toThrow()
  })

  it('does not lose an entry when a write fails', async () => {
    const dir = await scratchDir()
    const store = await openHistoryStore(dir)
    await store.add(entry(1))
    // The folder is gone, so the next write fails.
    await rm(dir, { recursive: true, force: true })
    await expect(store.add(entry(2))).rejects.toThrow()
    expect(store.list().map((item) => item.at)).toEqual([1])
    await expect(store.add(entry(3))).rejects.toThrow()
  })
})
