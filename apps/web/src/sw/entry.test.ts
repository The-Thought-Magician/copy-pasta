import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('service worker entry', () => {
  it('installs the worker with the build id and shell list', async () => {
    vi.stubGlobal('__BUILD_ID__', 'abc123')
    vi.stubGlobal('__SHELL__', ['/', '/assets/x.js'])
    vi.stubGlobal('indexedDB', {})
    const added: string[] = []
    vi.spyOn(self, 'addEventListener').mockImplementation(((type: string) => {
      added.push(type)
    }) as never)
    await import('./entry.ts')
    expect(added.sort()).toEqual(['activate', 'fetch', 'install', 'notificationclick', 'push'])
  })
})
