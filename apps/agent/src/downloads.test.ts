import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { POWERSHELL } from './clipboard.ts'
import { createDownloadsFinder } from './downloads.ts'

async function setup() {
  const dir = join(await scratchDir(), 'mnt', 'c', 'Users', 'me', 'Downloads')
  await mkdir(dir, { recursive: true })
  const fake = new FakeRun()
  const find = createDownloadsFinder(fake.run, [dir])
  return { dir, fake, find }
}

describe('downloads folder', () => {
  it('asks PowerShell for the known folder and converts it with wslpath', async () => {
    const { dir, fake, find } = await setup()
    fake.results.push({ code: 0, stdout: 'C:\\Users\\me\\Downloads\r\n', stderr: '' })
    fake.results.push({ code: 0, stdout: `${dir}\n`, stderr: '' })
    expect(await find()).toBe(dir)
    expect(fake.calls[0]?.file).toBe(POWERSHELL)
    expect(fake.calls[0]?.options.input).toContain('shell:Downloads')
    expect(fake.calls[0]?.options.cwd).toBe('/mnt/c')
    expect(fake.calls[1]?.file).toBe('/usr/bin/wslpath')
    expect(fake.calls[1]?.args).toEqual(['-u', 'C:\\Users\\me\\Downloads'])
  })

  it('uses a script that exits 1 on any failing line', async () => {
    const { dir, fake, find } = await setup()
    fake.results.push({ code: 0, stdout: 'C:\\Users\\me\\Downloads\r\n', stderr: '' })
    fake.results.push({ code: 0, stdout: `${dir}\n`, stderr: '' })
    await find()
    expect(fake.calls[0]?.options.input).toMatch(/^try \{ [^\n]* \} catch \{ exit 1 \}; exit 0\n$/)
  })

  it('looks only once', async () => {
    const { dir, fake, find } = await setup()
    fake.results.push({ code: 0, stdout: 'C:\\Users\\me\\Downloads\r\n', stderr: '' })
    fake.results.push({ code: 0, stdout: `${dir}\n`, stderr: '' })
    await find()
    await find()
    expect(fake.calls).toHaveLength(2)
  })

  it('shares one lookup between calls made together', async () => {
    const { dir, fake, find } = await setup()
    fake.results.push({ code: 0, stdout: 'C:\\Users\\me\\Downloads\r\n', stderr: '' })
    fake.results.push({ code: 0, stdout: `${dir}\n`, stderr: '' })
    expect(await Promise.all([find(), find()])).toEqual([dir, dir])
    expect(fake.calls).toHaveLength(2)
  })

  it('does not remember a failure', async () => {
    const { dir, fake, find } = await setup()
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(find()).rejects.toThrow('downloads folder lookup failed')
    fake.results.push({ code: 0, stdout: 'C:\\Users\\me\\Downloads\r\n', stderr: '' })
    fake.results.push({ code: 0, stdout: `${dir}\n`, stderr: '' })
    expect(await find()).toBe(dir)
  })

  it.each([
    ['empty output', ''],
    ['a relative path', 'Downloads'],
    ['an option-like path', '-x:\\a'],
    ['a UNC path', '\\\\server\\share'],
  ])('refuses %s from PowerShell', async (_name, stdout) => {
    const { fake, find } = await setup()
    fake.results.push({ code: 0, stdout, stderr: '' })
    await expect(find()).rejects.toThrow('downloads folder lookup failed')
    expect(fake.calls).toHaveLength(1)
  })

  it('fails when wslpath fails', async () => {
    const { fake, find } = await setup()
    fake.results.push({ code: 0, stdout: 'C:\\Users\\me\\Downloads\r\n', stderr: '' })
    fake.results.push({ code: 1, stdout: '', stderr: '' })
    await expect(find()).rejects.toThrow('downloads folder lookup failed')
  })

  it('refuses a result outside /mnt or one that is not a directory', async () => {
    const { dir, fake } = await setup()
    const strict = createDownloadsFinder(fake.run, ['/mnt/'])
    fake.results.push({ code: 0, stdout: 'C:\\x\r\n', stderr: '' })
    fake.results.push({ code: 0, stdout: `${dir}\n`, stderr: '' })
    await expect(strict()).rejects.toThrow('downloads folder lookup failed')
    fake.results.push({ code: 0, stdout: 'C:\\x\r\n', stderr: '' })
    fake.results.push({ code: 0, stdout: `${dir}/missing\n`, stderr: '' })
    await expect(createDownloadsFinder(fake.run, [dir])()).rejects.toThrow(
      'downloads folder lookup failed',
    )
  })
})
