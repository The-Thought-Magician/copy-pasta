import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { createUnixPaths } from './unixpaths.ts'

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
const env = { DISPLAY: ':0' }

async function rig(os: 'linux' | 'darwin') {
  const home = await scratchDir()
  const fake = new FakeRun()
  return { home, fake, paths: createUnixPaths({ run: fake.run, os, env, home }) }
}

describe('open', () => {
  it.each([
    ['linux', 'xdg-open'],
    ['darwin', 'open'],
  ] as const)('starts %s with the path as the only argument', async (os, opener) => {
    const { home, fake, paths } = await rig(os)
    const file = join(home, '-weird name; rm -rf ~ & $(x).txt')
    await writeFile(file, 'x')
    await paths.open(file)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]).toMatchObject({ file: opener, args: [file], options: { env } })
  })

  it('opens a folder and refuses a path that does not exist', async () => {
    const { home, fake, paths } = await rig('linux')
    await paths.open(home)
    await expect(paths.open(join(home, 'gone'))).rejects.toMatchObject({ code: 'not_found' })
    await expect(paths.open('C:\\Users\\me')).rejects.toMatchObject({ code: 'not_found' })
    expect(fake.calls).toHaveLength(1)
  })

  it('fails when the opener fails or cannot start', async () => {
    const { home, fake, paths } = await rig('linux')
    fake.results.push({ code: 3, stdout: '', stderr: '' }, new Error('ENOENT'))
    await expect(paths.open(home)).rejects.toMatchObject({ code: 'failed' })
    await expect(paths.open(home)).rejects.toMatchObject({ code: 'failed' })
  })
})

describe('place', () => {
  it('opens home without asking xdg-user-dir', async () => {
    const { home, fake, paths } = await rig('linux')
    await paths.place('home')
    expect(fake.calls.map((call) => call.file)).toEqual(['xdg-open'])
    expect(fake.calls[0]?.args).toEqual([home])
  })

  it.each([
    ['documents', 'DOCUMENTS'],
    ['downloads', 'DOWNLOAD'],
    ['desktop', 'DESKTOP'],
  ] as const)('opens %s from xdg-user-dir on Linux', async (place, xdg) => {
    const { home, fake, paths } = await rig('linux')
    const folder = join(home, 'custom', xdg)
    await mkdir(folder, { recursive: true })
    fake.results.push(ok(`${folder}\n`))
    await paths.place(place)
    expect(fake.calls[0]).toMatchObject({ file: 'xdg-user-dir', args: [xdg], options: { env } })
    expect(fake.calls[1]).toMatchObject({ file: 'xdg-open', args: [folder] })
  })

  it.each([
    ['the home folder', ok('HOME\n')],
    ['a relative path', ok('Documents\n')],
    ['an untidy path', ok('/a/../b\n')],
    ['a failure', { code: 1, stdout: '/x', stderr: '' }],
    ['a missing tool', new Error('ENOENT')],
  ])('uses ~/Documents when xdg-user-dir gives %s', async (_name, result) => {
    const { home, fake, paths } = await rig('linux')
    await mkdir(join(home, 'Documents'))
    fake.results.push(
      result instanceof Error ? result : result.stdout === 'HOME\n' ? ok(`${home}\n`) : result,
    )
    await paths.place('documents')
    expect(fake.calls[1]?.args).toEqual([join(home, 'Documents')])
  })

  it('uses the fixed folders on macOS', async () => {
    const { home, fake, paths } = await rig('darwin')
    await mkdir(join(home, 'Desktop'))
    await paths.place('desktop')
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]).toMatchObject({ file: 'open', args: [join(home, 'Desktop')] })
  })

  it('reports a quick place that is not there', async () => {
    const { paths } = await rig('darwin')
    await expect(paths.place('downloads')).rejects.toMatchObject({ code: 'not_found' })
  })
})
