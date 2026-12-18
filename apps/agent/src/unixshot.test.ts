import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { fakeJpeg } from '../test/jpeg.ts'
import type { Geometry } from './desktop.ts'
import {
  dragSteps,
  jpegSize,
  linuxLocked,
  onPath,
  pictureSize,
  pointOf,
  serial,
} from './unixshot.ts'

const geometry: Geometry = {
  width: 1600,
  height: 900,
  left: -100,
  top: 50,
  desktopWidth: 3200,
  desktopHeight: 1800,
}

describe('onPath', () => {
  const exists = (path: string) => path === '/usr/bin/xdotool'
  it('finds a tool in a PATH folder', () => {
    expect(onPath('xdotool', { PATH: '/bin::/usr/bin' }, exists)).toBe(true)
    expect(onPath('grim', { PATH: '/bin:/usr/bin' }, exists)).toBe(false)
    expect(onPath('xdotool', {}, exists)).toBe(false)
  })
})

describe('pictureSize', () => {
  it('limits the width and keeps the shape', () => {
    expect(pictureSize(3840, 2160)).toEqual({ width: 1600, height: 900 })
    expect(pictureSize(1280, 720)).toEqual({ width: 1280, height: 720 })
    expect(pictureSize(5000, 1)).toEqual({ width: 1600, height: 1 })
  })
})

describe('pointOf', () => {
  it('maps the middle of a picture pixel onto the desktop', () => {
    expect(pointOf(0, 0, geometry)).toEqual([-99, 51])
    expect(pointOf(1599, 899, geometry)).toEqual([3099, 1849])
    expect(pointOf(800, 450, geometry)).toEqual([1501, 951])
  })

  it('refuses without a picture and outside it', () => {
    expect(() => pointOf(0, 0, undefined)).toThrow(expect.objectContaining({ code: 'no_screen' }))
    expect(() => pointOf(1600, 0, geometry)).toThrow(
      expect.objectContaining({ code: 'out_of_range' }),
    )
    expect(() => pointOf(0, 900, geometry)).toThrow(
      expect.objectContaining({ code: 'out_of_range' }),
    )
  })
})

describe('dragSteps', () => {
  it('walks from the start to the target', () => {
    expect(dragSteps([0, 0], [100, 40], 4)).toEqual([
      [25, 10],
      [50, 20],
      [75, 30],
      [100, 40],
    ])
  })
})

describe('jpegSize', () => {
  it('reads the frame header', () => {
    expect(jpegSize(fakeJpeg(800, 600))).toEqual({ width: 800, height: 600 })
  })

  it('skips other segments first', () => {
    const other = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc2, 0, 17, 8, 0, 9, 0, 7, 0, 0, 0,
    ])
    expect(jpegSize(other)).toEqual({ width: 7, height: 9 })
  })

  it.each([
    ['not a JPEG', Buffer.from('hello world, not a jpeg')],
    ['no marker where one belongs', Buffer.from([0xff, 0xd8, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])],
    ['no frame header', Buffer.from([0xff, 0xd8, 0xff, 0xc4, 0, 2, 0xff, 0xd9, 0, 0, 0, 0, 0])],
    ['empty', Buffer.alloc(0)],
  ])('returns nothing for %s', (_name, bytes) => {
    expect(jpegSize(bytes)).toBeUndefined()
  })
})

describe('serial', () => {
  it('runs one job at a time and survives a failure', async () => {
    const alone = serial()
    const order: string[] = []
    const first = alone(async () => {
      order.push('first start')
      await Promise.resolve()
      order.push('first end')
      throw new Error('boom')
    })
    const second = alone(async () => {
      order.push('second')
      return 2
    })
    await expect(first).rejects.toThrow('boom')
    expect(await second).toBe(2)
    expect(order).toEqual(['first start', 'first end', 'second'])
  })
})

describe('linuxLocked', () => {
  const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' })

  it('is true only when logind says the session is locked', async () => {
    const fake = new FakeRun()
    fake.results.push(ok('c2\n'), ok('yes\n'))
    expect(await linuxLocked(fake.run, 1000, { A: '1' })).toBe(true)
    expect(fake.calls.map((call) => [call.file, call.args])).toEqual([
      ['loginctl', ['show-user', '1000', '--property=Display', '--value']],
      ['loginctl', ['show-session', 'c2', '--property=LockedHint', '--value']],
    ])
    expect(fake.calls[0]?.options.env).toEqual({ A: '1' })
  })

  it.each([
    ['unlocked', [ok('c2'), ok('no')]],
    ['a failing show-session', [ok('c2'), { code: 1, stdout: 'yes', stderr: '' }]],
    ['no session', [ok('')]],
    ['a session name with odd characters', [ok('c2; reboot')]],
    ['a failing show-user', [{ code: 1, stdout: 'c2', stderr: '' }]],
    ['a missing loginctl', [new Error('ENOENT')]],
  ])('is false for %s', async (_name, results) => {
    const fake = new FakeRun()
    fake.results.push(...results)
    expect(await linuxLocked(fake.run, 1000, {})).toBe(false)
  })
})
