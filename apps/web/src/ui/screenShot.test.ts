import { type AgentMessage, toBase64Url } from '@copy-pasta/protocol'
import { describe, expect, it } from 'vitest'
import { FakeConnection } from '../../test/fake-connection.ts'
import { ConnectionLostError } from '../net/connection.ts'
import { isTap, readScreen, scrollSteps, toPicture } from './screenShot.ts'

const image = (parts: number, bytes: number): AgentMessage => ({
  t: 'screen.image',
  re: 'r1',
  parts,
  bytes,
  width: 1600,
  height: 900,
  left: 0,
  top: 0,
  desktopWidth: 1920,
  desktopHeight: 1080,
})
const part = (index: number, bytes: number[], shot = 'r1'): AgentMessage => ({
  t: 'screen.part',
  shot,
  index,
  data: toBase64Url(new Uint8Array(bytes)),
})

async function read(conn: FakeConnection) {
  const made: Blob[] = []
  const done = readScreen(
    conn,
    () => 1234,
    (blob) => {
      made.push(blob)
      return 'blob:picture'
    },
  )
  return { done, made }
}

describe('readScreen for one monitor', () => {
  it('asks for that monitor with its own request, and reads the same parts', async () => {
    const conn = new FakeConnection()
    const done = readScreen(
      conn,
      () => 5,
      () => 'blob:picture',
      2,
    )
    expect(conn.last.message).toEqual({ t: 'mon.shot', re: 'r1', monitor: 2 })
    conn.emit(part(0, [1, 2, 3]))
    conn.last.resolve(image(1, 3))
    expect(await done).toEqual({ url: 'blob:picture', width: 1600, height: 900, at: 5 })
  })
})

describe('readScreen', () => {
  it('asks for the screen and puts the parts together in order', async () => {
    const conn = new FakeConnection()
    const { done, made } = await read(conn)
    expect(conn.last.message).toEqual({ t: 'screen.get', re: 'r1' })
    conn.emit(part(1, [4, 5]))
    conn.emit(part(0, [1, 2, 3]))
    conn.last.resolve(image(2, 5))
    expect(await done).toEqual({ url: 'blob:picture', width: 1600, height: 900, at: 1234 })
    expect(made[0]?.type).toBe('image/jpeg')
    expect([...new Uint8Array(await (made[0] as Blob).arrayBuffer())]).toEqual([1, 2, 3, 4, 5])
    expect(conn.messageListeners.size).toBe(0)
  })

  it('ignores parts of another request and messages that are not parts', async () => {
    const conn = new FakeConnection()
    const { done } = await read(conn)
    conn.emit(part(0, [9, 9], 'other'))
    conn.emit({ t: 'ok', re: 'x' })
    conn.emit(part(0, [1]))
    conn.last.resolve(image(1, 1))
    await expect(done).resolves.toMatchObject({ url: 'blob:picture' })
  })

  it.each([
    ['a part is missing', [part(0, [1])], image(2, 1)],
    ['the size is wrong', [part(0, [1, 2])], image(1, 3)],
    ['the answer is not a picture', [], { t: 'ok', re: 'r1' } as AgentMessage],
  ])('fails when %s', async (_name, parts, answer) => {
    const conn = new FakeConnection()
    const { done } = await read(conn)
    for (const one of parts) conn.emit(one)
    conn.last.resolve(answer)
    await expect(done).rejects.toThrow()
    expect(conn.messageListeners.size).toBe(0)
  })

  it('stops listening when the request fails', async () => {
    const conn = new FakeConnection()
    const { done } = await read(conn)
    conn.last.reject(new ConnectionLostError())
    await expect(done).rejects.toBeInstanceOf(ConnectionLostError)
    expect(conn.messageListeners.size).toBe(0)
  })

  it('makes a blob URL of the picture by default', async () => {
    const conn = new FakeConnection()
    const made: Blob[] = []
    URL.createObjectURL = (blob) => {
      made.push(blob as Blob)
      return 'blob:default'
    }
    const done = readScreen(conn, () => 1)
    conn.emit(part(0, [1]))
    conn.last.resolve(image(1, 1))
    expect((await done).url).toBe('blob:default')
    expect(made).toHaveLength(1)
  })
})

describe('gestures', () => {
  it('tells a tap from a move', () => {
    expect(isTap({ x: 10, y: 10, toX: 15, toY: 15 })).toBe(true)
    expect(isTap({ x: 10, y: 10, toX: 10, toY: 40 })).toBe(false)
  })

  it('turns a swipe into wheel notches, a finger moving up being a wheel down', () => {
    expect(scrollSteps(-80)).toBe(-2)
    expect(scrollSteps(80)).toBe(2)
    expect(scrollSteps(10)).toBe(0)
    expect(scrollSteps(-5000)).toBe(-20)
    expect(scrollSteps(5000)).toBe(20)
  })

  const box = { left: 10, top: 20, width: 200, height: 100 }
  const picture = { width: 1600, height: 800 }

  it('maps a point of the screen to a pixel of the picture', () => {
    expect(toPicture({ x: 10, y: 20 }, box, picture)).toEqual({ x: 0, y: 0 })
    expect(toPicture({ x: 110, y: 70 }, box, picture)).toEqual({ x: 800, y: 400 })
    expect(toPicture({ x: 209.9, y: 119.9 }, box, picture)).toEqual({ x: 1599, y: 799 })
  })

  it('gives nothing outside the picture or for an empty box', () => {
    expect(toPicture({ x: 9, y: 50 }, box, picture)).toBeUndefined()
    expect(toPicture({ x: 50, y: 19 }, box, picture)).toBeUndefined()
    expect(toPicture({ x: 210, y: 50 }, box, picture)).toBeUndefined()
    expect(toPicture({ x: 50, y: 120 }, box, picture)).toBeUndefined()
    expect(toPicture({ x: 0, y: 0 }, { ...box, width: 0 }, picture)).toBeUndefined()
    expect(toPicture({ x: 0, y: 0 }, { ...box, height: 0 }, picture)).toBeUndefined()
  })
})
