// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import {
  MAX_SHARED_FILES,
  openShareStore,
  SHARE_TTL_MS,
  type Shared,
  sharedFromForm,
} from './share.ts'

const NOW = 5_000_000
const item = (at = NOW): Shared => ({
  title: 't',
  text: 'hello',
  url: '',
  files: [new File(['abc'], 'a.txt', { type: 'text/plain' })],
  at,
})

describe('the share store', () => {
  it('has nothing at first', async () => {
    expect(await openShareStore(new IDBFactory()).load(NOW)).toBeUndefined()
  })

  it('keeps an item with its files until cleared, across stores on one database', async () => {
    const idb = new IDBFactory()
    await openShareStore(idb).put(item())
    const back = await openShareStore(idb).load(NOW + 1000)
    expect(back?.text).toBe('hello')
    expect(back?.files[0]?.name).toBe('a.txt')
    expect(await back?.files[0]?.text()).toBe('abc')
    await openShareStore(idb).clear()
    expect(await openShareStore(idb).load(NOW)).toBeUndefined()
  })

  it('keeps one item: a new share replaces the old', async () => {
    const store = openShareStore(new IDBFactory())
    await store.put(item())
    await store.put({ ...item(), text: 'second' })
    expect((await store.load(NOW))?.text).toBe('second')
  })

  it('tells that a share replaced one that was not sent, but not after ten minutes', async () => {
    const store = openShareStore(new IDBFactory())
    await store.put(item())
    expect((await store.load(NOW))?.replaced).toBeUndefined()
    await store.put({ ...item(NOW + 5000), text: 'second' })
    expect(await store.load(NOW + 5000)).toMatchObject({ text: 'second', replaced: true })
    await store.put(item(NOW + 5000 + SHARE_TTL_MS + 1))
    expect((await store.load(NOW + 5000 + SHARE_TTL_MS + 1))?.replaced).toBeUndefined()
    await store.clear()
    await store.put(item())
    await store.put(item(NOW - 1))
    expect((await store.load(NOW))?.replaced).toBeUndefined()
  })

  it('drops an item after ten minutes, and deletes it', async () => {
    const store = openShareStore(new IDBFactory())
    await store.put(item())
    expect(await store.load(NOW + SHARE_TTL_MS)).toBeDefined()
    expect(await store.load(NOW + SHARE_TTL_MS + 1)).toBeUndefined()
    expect(await store.load(NOW)).toBeUndefined()
  })

  it('drops an item stamped in the future, for example after a clock change', async () => {
    const store = openShareStore(new IDBFactory())
    await store.put(item(NOW + 60_000))
    expect(await store.load(NOW)).toBeUndefined()
  })
})

describe('sharedFromForm', () => {
  it('reads text, link, title and files', () => {
    const form = new FormData()
    form.set('title', 'T')
    form.set('text', 'look')
    form.set('url', 'https://example.com/')
    form.append('files', new File(['x'], 'x.png'))
    expect(sharedFromForm(form, NOW)).toMatchObject({
      title: 'T',
      text: 'look',
      url: 'https://example.com/',
      at: NOW,
    })
    expect(sharedFromForm(form, NOW)?.files).toHaveLength(1)
  })

  it('accepts a share of only one kind', () => {
    for (const name of ['title', 'text', 'url']) {
      const form = new FormData()
      form.set(name, 'v')
      expect(sharedFromForm(form, NOW)).toBeDefined()
    }
    const form = new FormData()
    form.append('files', new File(['x'], 'x'))
    expect(sharedFromForm(form, NOW)?.files).toHaveLength(1)
  })

  it('returns nothing for an empty share, and ignores a file sent as a text field', () => {
    expect(sharedFromForm(new FormData(), NOW)).toBeUndefined()
    const form = new FormData()
    form.set('text', new File(['x'], 'x'))
    expect(sharedFromForm(form, NOW)).toBeUndefined()
  })

  it('keeps files only up to 100 MB together, and says how many were left out', () => {
    const big = (name: string, size: number) =>
      Object.defineProperty(new File(['x'], name), 'size', { value: size })
    const form = new FormData()
    form.append('files', big('a', 60 * 1024 * 1024))
    form.append('files', big('b', 60 * 1024 * 1024))
    form.append('files', big('c', 1))
    const shared = sharedFromForm(form, NOW)
    expect(shared?.files.map((f) => f.name)).toEqual(['a'])
    expect(shared?.left).toBe(2)
    const fits = new FormData()
    fits.append('files', big('a', 100 * 1024 * 1024))
    expect(sharedFromForm(fits, NOW)?.left).toBeUndefined()
  })

  it('keeps at most ten files and cuts a huge text', () => {
    const form = new FormData()
    for (let i = 0; i < MAX_SHARED_FILES + 3; i += 1) form.append('files', new File(['x'], `${i}`))
    form.set('text', 'x'.repeat(200_000))
    const shared = sharedFromForm(form, NOW)
    expect(shared?.files).toHaveLength(MAX_SHARED_FILES)
    expect(shared?.left).toBe(3)
    expect(shared?.text).toHaveLength(100_000)
  })
})
