import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { POWERSHELL } from './clipboard.ts'
import { createInstaller, type Files, nodeFiles } from './workerexe.ts'

class FakeFiles implements Files {
  present = new Set<string>()
  written = new Map<string, string>()
  removed: string[] = []
  renames: string[][] = []
  made: string[] = []
  listing: string[] = []
  exists = async (path: string) => this.present.has(path)
  mkdir = async (path: string) => void this.made.push(path)
  write = async (path: string, text: string) => void this.written.set(path, text)
  rename = async (from: string, to: string) => {
    this.renames.push([from, to])
  }
  list = async () => this.listing
  remove = async (path: string) => void this.removed.push(path)
}

const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' })
const DIR = '/mnt/c/Users/me/AppData/Local/copy-pasta'

function setup() {
  const fake = new FakeRun()
  const files = new FakeFiles()
  const install = createInstaller({
    run: fake.run,
    files,
    source: 'class X {}',
    hash: 'abcdef012345',
  })
  // The local folder, its WSL path, the two Windows paths, the compiler, the self-test.
  fake.results.push(
    ok('C:\\Users\\me\\AppData\\Local\r\n'),
    ok('/mnt/c/Users/me/AppData/Local\n'),
    ok('C:\\Users\\me\\AppData\\Local\\copy-pasta\\worker-abcdef012345-new.exe\n'),
    ok('C:\\Users\\me\\AppData\\Local\\copy-pasta\\worker-abcdef012345.cs\n'),
    ok(''),
    ok('self-test ok\n'),
  )
  return { fake, files, install }
}

describe('the worker installer', () => {
  it('compiles the worker into the per-user folder and checks it before keeping it', async () => {
    const { fake, files, install } = setup()
    files.listing = [
      'worker-abcdef012345.exe',
      'worker-0123456789ab.exe',
      'worker-0123456789ab.cs',
      'notes.txt',
    ]
    expect(await install()).toBe(`${DIR}/worker-abcdef012345.exe`)
    expect(files.made).toEqual([DIR])
    expect(files.written.get(`${DIR}/worker-abcdef012345.cs`)).toBe('class X {}')
    const [profile, , , , csc, test] = fake.calls
    expect(profile?.file).toBe(POWERSHELL)
    expect(csc?.file).toContain('csc.exe')
    expect(csc?.args).toEqual([
      '/nologo',
      '/target:exe',
      '/optimize',
      '/out:C:\\Users\\me\\AppData\\Local\\copy-pasta\\worker-abcdef012345-new.exe',
      '/r:System.Drawing.dll',
      '/r:System.Web.Extensions.dll',
      'C:\\Users\\me\\AppData\\Local\\copy-pasta\\worker-abcdef012345.cs',
    ])
    expect(test).toMatchObject({
      file: `${DIR}/worker-abcdef012345-new.exe`,
      args: ['--self-test'],
    })
    expect(files.renames).toEqual([
      [`${DIR}/worker-abcdef012345-new.exe`, `${DIR}/worker-abcdef012345.exe`],
    ])
    expect(files.removed).toEqual([
      `${DIR}/worker-0123456789ab.exe`,
      `${DIR}/worker-0123456789ab.cs`,
    ])
  })

  it('reuses a program built from the same source, and remembers where it is', async () => {
    const { fake, files, install } = setup()
    files.present.add(`${DIR}/worker-abcdef012345.exe`)
    expect(await install()).toBe(`${DIR}/worker-abcdef012345.exe`)
    expect(fake.calls).toHaveLength(2)
    expect(await install()).toBe(`${DIR}/worker-abcdef012345.exe`)
    expect(fake.calls).toHaveLength(2)
    expect(files.written.size).toBe(0)
  })

  it('gives up when the profile folder is not a Windows path', async () => {
    const { fake, install } = setup()
    fake.results[0] = ok('not a path')
    expect(await install()).toBeUndefined()
  })

  it('gives up when PowerShell fails', async () => {
    const { fake, install } = setup()
    fake.results[0] = { code: 1, stdout: 'C:\\x', stderr: '' }
    expect(await install()).toBeUndefined()
  })

  it('gives up when a path cannot be converted', async () => {
    const { fake, install } = setup()
    fake.results[1] = { code: 1, stdout: '', stderr: '' }
    expect(await install()).toBeUndefined()
  })

  it('gives up when the compiler fails, and keeps nothing', async () => {
    const { fake, files, install } = setup()
    fake.results[4] = { code: 1, stdout: 'error', stderr: '' }
    expect(await install()).toBeUndefined()
    expect(files.renames).toEqual([])
  })

  it('gives up when the new program fails its self-test', async () => {
    const { fake, files, install } = setup()
    fake.results[5] = ok('self-test failed: hash')
    expect(await install()).toBeUndefined()
    expect(files.renames).toEqual([])
  })

  it('gives up when the run itself fails', async () => {
    const { fake, install } = setup()
    fake.results[0] = new Error('no powershell')
    expect(await install()).toBeUndefined()
  })
})

describe('the real files', () => {
  it('make a folder, write, rename, list and remove', async () => {
    const root = await scratchDir()
    {
      const dir = join(root, 'a', 'b')
      await nodeFiles.mkdir(dir)
      await nodeFiles.write(join(dir, 'x.cs'), 'text')
      await nodeFiles.rename(join(dir, 'x.cs'), join(dir, 'y.cs'))
      expect(await nodeFiles.exists(join(dir, 'y.cs'))).toBe(true)
      expect(await nodeFiles.exists(join(dir, 'x.cs'))).toBe(false)
      expect(await nodeFiles.list(dir)).toEqual(['y.cs'])
      await nodeFiles.remove(join(dir, 'y.cs'))
      await nodeFiles.remove(join(dir, 'y.cs'))
      expect(await readdir(dir)).toEqual([])
      await writeFile(join(dir, 'z'), '')
    }
  })
})
