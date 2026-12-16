import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { createUnixDownloads } from './unixdownloads.ts'

async function setup(os: 'linux' | 'darwin') {
  const home = await scratchDir()
  const fake = new FakeRun()
  const env = { HOME: home, PATH: '/usr/bin' }
  return { home, fake, find: createUnixDownloads(os, { run: fake.run, home, env }) }
}

const isDir = (path: string) => stat(path).then((info) => info.isDirectory())

describe('Linux downloads folder', () => {
  it('asks xdg-user-dir with the given environment', async () => {
    const { home, fake, find } = await setup('linux')
    const dir = join(home, 'Descargas')
    fake.results.push({ code: 0, stdout: `${dir}\n`, stderr: '' })
    expect(await find()).toBe(dir)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.file).toBe('xdg-user-dir')
    expect(fake.calls[0]?.args).toEqual(['DOWNLOAD'])
    expect(fake.calls[0]?.options.env).toEqual({ HOME: home, PATH: '/usr/bin' })
    expect(await isDir(dir)).toBe(true)
  })

  it.each([
    [
      'prints the home folder, as xdg-user-dir does when none is set',
      (home: string) => `${home}\n`,
    ],
    ['prints the home folder with a slash', (home: string) => `${home}/\n`],
    ['prints nothing', () => ''],
    ['prints a relative path', () => 'Downloads'],
  ])('uses ~/Downloads when it %s', async (_name, print) => {
    const { home, fake, find } = await setup('linux')
    fake.results.push({ code: 0, stdout: print(home), stderr: '' })
    expect(await find()).toBe(join(home, 'Downloads'))
    expect(await isDir(join(home, 'Downloads'))).toBe(true)
  })

  it('uses ~/Downloads when xdg-user-dir fails or is missing', async () => {
    const { home, fake, find } = await setup('linux')
    fake.results.push({ code: 1, stdout: '/elsewhere\n', stderr: '' })
    expect(await find()).toBe(join(home, 'Downloads'))
    fake.results.push(Object.assign(new Error('spawn xdg-user-dir ENOENT'), { code: 'ENOENT' }))
    expect(await find()).toBe(join(home, 'Downloads'))
  })

  it('ignores a path that is not in its plain form', async () => {
    const { home, fake, find } = await setup('linux')
    fake.results.push({ code: 0, stdout: `${home}/a/../..\n`, stderr: '' })
    expect(await find()).toBe(join(home, 'Downloads'))
  })
})

describe('macOS downloads folder', () => {
  it('is ~/Downloads and runs nothing', async () => {
    const { home, fake, find } = await setup('darwin')
    expect(await find()).toBe(join(home, 'Downloads'))
    expect(fake.calls).toEqual([])
    expect(await isDir(join(home, 'Downloads'))).toBe(true)
  })
})
