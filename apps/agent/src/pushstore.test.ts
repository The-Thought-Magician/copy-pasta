import { chmod, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_MODES, toBase64Url } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { scratchDir } from '../test/scratch.ts'
import { memoryPushStore, openPushStore } from './pushstore.ts'

const entry = {
  sub: {
    endpoint: 'https://push.example.com/a',
    p256dh: toBase64Url(new Uint8Array(65).fill(4)),
    auth: toBase64Url(new Uint8Array(16).fill(1)),
  },
  modes: DEFAULT_MODES,
}

describe('push store', () => {
  it('keeps a subscription per device on disk, private to the owner', async () => {
    const dir = await scratchDir()
    const store = await openPushStore(dir)
    expect(store.ids()).toEqual([])
    await store.set('dev-1', entry)
    expect((await stat(join(dir, 'push.json'))).mode & 0o777).toBe(0o600)
    const again = await openPushStore(dir)
    expect(again.ids()).toEqual(['dev-1'])
    expect(again.get('dev-1')).toEqual(entry)
    expect(again.get('dev-2')).toBeUndefined()
  })

  it('hands out copies, so an edit outside changes nothing', async () => {
    const store = memoryPushStore()
    await store.set('dev-1', entry)
    const got = store.get('dev-1')
    if (got) got.modes.done = 'off'
    expect(store.get('dev-1')?.modes.done).toBe('loud')
  })

  it('forgets a device, and says whether there was one', async () => {
    const store = memoryPushStore()
    await store.set('dev-1', entry)
    await store.set('dev-2', entry)
    expect(await store.remove('dev-1')).toBe(true)
    expect(await store.remove('dev-1')).toBe(false)
    expect(store.ids()).toEqual(['dev-2'])
  })

  it('refuses a file that is not a subscription list', async () => {
    const dir = await scratchDir()
    await writeFile(join(dir, 'push.json'), '{"subs":{"a":{"sub":1}}}')
    await chmod(join(dir, 'push.json'), 0o600)
    await expect(openPushStore(dir)).rejects.toThrow('push.json is invalid')
  })

  it('keeps going after a write fails', async () => {
    const dir = await scratchDir()
    const store = await openPushStore(dir)
    await chmod(dir, 0o500)
    try {
      await expect(store.set('dev-1', entry)).rejects.toThrow()
    } finally {
      await chmod(dir, 0o700)
    }
    expect(store.ids()).toEqual([])
    await store.set('dev-1', entry)
    expect(store.ids()).toEqual(['dev-1'])
  })
})
