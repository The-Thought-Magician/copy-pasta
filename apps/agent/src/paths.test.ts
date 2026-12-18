import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { POWERSHELL } from './clipboard.ts'
import { createWindowsPaths, PathError } from './paths.ts'

const EXPLORER = '/mnt/c/Windows/explorer.exe'
const RUNDLL = '/mnt/c/Windows/System32/rundll32.exe'
const ok = (stdout: string) => ({ code: 0, stdout: `${stdout}\n`, stderr: '' })

async function setup() {
  const dir = await scratchDir()
  const folder = join(dir, 'My Folder')
  const file = join(dir, 'my file.pdf')
  await mkdir(folder)
  await writeFile(file, 'x')
  const fake = new FakeRun()
  const paths = createWindowsPaths({ run: fake.run, home: folder })
  return { dir, folder, file, fake, paths }
}

describe('open a path', () => {
  it('opens a Linux folder in Explorer with its Windows form as one argument', async () => {
    const { folder, fake, paths } = await setup()
    fake.results.push(ok('\\\\wsl.localhost\\Ubuntu\\my folder'))
    await paths.open(folder)
    expect(fake.calls.map((call) => [call.file, call.args])).toEqual([
      ['/usr/bin/wslpath', ['-w', folder]],
      [EXPLORER, ['\\\\wsl.localhost\\Ubuntu\\my folder']],
    ])
    expect(fake.calls[1]?.options.cwd).toBe('/mnt/c')
  })

  it('opens a file in its default app through rundll32, never a shell', async () => {
    const { file, fake, paths } = await setup()
    fake.results.push(ok('C:\\Users\\me & you\\my file.pdf'))
    await paths.open(file)
    expect(fake.calls[1]).toMatchObject({
      file: RUNDLL,
      args: ['url.dll,FileProtocolHandler', 'C:\\Users\\me & you\\my file.pdf'],
    })
    expect(fake.calls.map((call) => call.file)).not.toContain('cmd.exe')
  })

  it('converts a Windows path to a Linux one to check it, then back to normalize it', async () => {
    const { folder, fake, paths } = await setup()
    fake.results.push(ok(folder), ok('C:\\data'))
    await paths.open('C:/data')
    expect(fake.calls.map((call) => [call.file, call.args])).toEqual([
      ['/usr/bin/wslpath', ['-u', 'C:/data']],
      ['/usr/bin/wslpath', ['-w', folder]],
      [EXPLORER, ['C:\\data']],
    ])
  })

  it('does not treat the exit code 1 of Explorer as a failure', async () => {
    const { folder, fake, paths } = await setup()
    fake.results.push(ok('C:\\data'), { code: 1, stdout: '', stderr: '' })
    await expect(paths.open(folder)).resolves.toBeUndefined()
  })

  it('fails when a file cannot be started', async () => {
    const { file, fake, paths } = await setup()
    fake.results.push(ok('C:\\a.pdf'), { code: 1, stdout: '', stderr: '' })
    await expect(paths.open(file)).rejects.toMatchObject({ code: 'failed' })
  })

  it('says there is nothing there, and starts nothing, when the path does not exist', async () => {
    const { dir, fake, paths } = await setup()
    await expect(paths.open(join(dir, 'missing'))).rejects.toMatchObject({ code: 'not_found' })
    fake.results.push(ok(join(dir, 'missing2')))
    await expect(paths.open('Z:\\missing')).rejects.toMatchObject({ code: 'not_found' })
    expect(fake.calls.map((call) => call.file)).toEqual(['/usr/bin/wslpath'])
  })

  it.each([
    ['wslpath fails', { code: 1, stdout: '', stderr: '' }],
    ['wslpath prints nothing', ok('')],
    ['a quote in the name', ok('C:\\a"b')],
    ['a pipe in the name', ok('C:\\a|b')],
    ['a wildcard in the name', ok('C:\\a*b')],
    ['an angle bracket in the name', ok('C:\\a<b')],
    ['a question mark in the name', ok('C:\\a?b')],
    ['no drive or network share', ok('relative\\path')],
  ])('refuses %s', async (_name, result) => {
    const { folder, fake, paths } = await setup()
    fake.results.push(result)
    await expect(paths.open(folder)).rejects.toBeInstanceOf(PathError)
    expect(fake.calls.map((call) => call.file)).toEqual(['/usr/bin/wslpath'])
  })

  it('lets a program that cannot start surface as it is', async () => {
    const { folder, fake, paths } = await setup()
    fake.results.push(ok('C:\\data'), new Error('spawn explorer.exe ENOENT'))
    await expect(paths.open(folder)).rejects.toThrow('ENOENT')
  })
})

describe('open a place', () => {
  it('opens the Linux home folder', async () => {
    const { folder, fake, paths } = await setup()
    fake.results.push(ok('C:\\home'))
    await paths.place('home')
    expect(fake.calls[0]?.args).toEqual(['-w', folder])
  })

  it.each([
    ['documents', 'shell:Personal'],
    ['downloads', 'shell:Downloads'],
    ['desktop', 'shell:Desktop'],
  ] as const)(
    'looks up the Windows %s folder and opens it like any other path',
    async (place, shell) => {
      const { dir, folder, fake } = await setup()
      const paths = createWindowsPaths({ run: fake.run, home: folder, prefixes: [dir] })
      fake.results.push(ok('C:\\Users\\me\\Thing'), ok(folder), ok('C:\\Users\\me\\Thing'))
      await paths.place(place)
      expect(fake.calls[0]?.file).toBe(POWERSHELL)
      expect(fake.calls[0]?.options.input).toContain(shell)
      expect(fake.calls.at(-1)).toMatchObject({ file: EXPLORER, args: ['C:\\Users\\me\\Thing'] })
    },
  )

  it('looks up each folder only once', async () => {
    const { dir, folder, fake } = await setup()
    const paths = createWindowsPaths({ run: fake.run, home: folder, prefixes: [dir] })
    fake.results.push(ok('C:\\a'), ok(folder), ok('C:\\a'), ok('C:\\a'), ok('C:\\a'))
    await paths.place('documents')
    await paths.place('documents')
    expect(fake.calls.filter((call) => call.file === POWERSHELL)).toHaveLength(1)
  })

  it('fails when the lookup fails', async () => {
    const { fake, paths } = await setup()
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(paths.place('desktop')).rejects.toMatchObject({ code: 'failed' })
  })
})
