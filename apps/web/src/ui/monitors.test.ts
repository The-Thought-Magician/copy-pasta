import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { loadChoice, readMonitors, saveChoice } from './monitors.ts'

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('the remembered monitor', () => {
  it('is kept for each laptop apart', () => {
    saveChoice('A', 2)
    saveChoice('B', 1)
    expect(loadChoice('A', 3)).toBe(2)
    expect(loadChoice('B', 3)).toBe(1)
    expect(loadChoice('C', 3)).toBeNull()
  })

  it('is forgotten for All, and for a monitor that is not there or is not a number', () => {
    saveChoice('A', 3)
    expect(loadChoice('A', 2)).toBeNull()
    saveChoice('A', null)
    expect(loadChoice('A', 3)).toBeNull()
    localStorage.setItem('copy-pasta:monitor:A', 'two')
    expect(loadChoice('A', 3)).toBeNull()
    localStorage.setItem('copy-pasta:monitor:A', '0')
    expect(loadChoice('A', 3)).toBeNull()
  })

  it('still works when the phone will not store anything', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(loadChoice('A', 3)).toBeNull()
    expect(() => saveChoice('A', 2)).not.toThrow()
  })

  it('still works when there is no storage at all', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(loadChoice('A', 3)).toBeNull()
    expect(() => saveChoice('A', 2)).not.toThrow()
    vi.unstubAllGlobals()
  })

  it('still works when asking for the storage throws', () => {
    vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(loadChoice('A', 3)).toBeNull()
    expect(() => saveChoice('A', 2)).not.toThrow()
  })
})

describe('the monitor list', () => {
  it('asks the laptop and returns the monitors', async () => {
    const conn = new FakeConnection()
    const list = readMonitors(conn)
    expect(conn.last.message).toEqual({ t: 'mon.get', re: 'r1' })
    const monitors = [{ id: 1, left: 0, top: 0, width: 1, height: 1, primary: true, dpi: 96 }]
    conn.last.resolve({ t: 'mon.list', re: 'r1', monitors })
    expect(await list).toEqual(monitors)
  })

  it('refuses another answer', async () => {
    const conn = new FakeConnection()
    const list = readMonitors(conn)
    conn.last.resolve({ t: 'ok', re: 'r1' })
    await expect(list).rejects.toThrow('unexpected reply')
  })
})
