import { readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeRun } from '../test/fakes.ts'
import { scratchDir } from '../test/scratch.ts'
import { POWERSHELL } from './clipboard.ts'
import { createInstaller, type Files, nodeFiles } from './workerexe.ts'

class FakeFiles implements Files {
  present = new Set<string>()
  written = new Map<string, string>()
  secrets = new Map<string, string>()
  sums = new Map<string, string>()
  removed: string[] = []
  renames: string[][] = []
  made: string[] = []
  madeNew: string[] = []
  listing: string[] = []
  exists = async (path: string) => this.present.has(path)
  mkdir = async (path: string) => void this.made.push(path)
  mkdirNew = async (path: string) => void this.madeNew.push(path)
  write = async (path: string, text: string) => void this.written.set(path, text)
  read = async (path: string) => this.secrets.get(path)
  secret = async (path: string, text: string) => void this.secrets.set(path, text)
  sha256 = async (path: string) => this.sums.get(path) ?? 'unknown'
  rename = async (from: string, to: string) => {
    this.renames.push([from, to])
    this.present.add(to)
    this.sums.set(to, this.sums.get(from) ?? 'unknown')
  }
  list = async () => this.listing
  remove = async (path: string) => {
    this.removed.push(path)
    this.present.delete(path)
  }
}

const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' })
const DIR = '/mnt/c/Users/me/AppData/Local/copy-pasta'
const WORK = `${DIR}/build-0123456789abcdef`
const EXE = `${DIR}/worker-abcdef012345.exe`
const RECORD = '/home/me/.config/copy-pasta/worker.sha256'

function setup() {
  const fake = new FakeRun()
  const files = new FakeFiles()
  files.sums.set(`${WORK}/worker.exe`, 'sum1')
  const install = createInstaller({
    run: fake.run,
    files,
    config: '/home/me/.config/copy-pasta',
    random: () => '0123456789abcdef',
    source: 'class X {}',
    hash: 'abcdef012345',
  })
  // The local folder, its WSL path, the two Windows paths, the compiler, the self-test.
  fake.results.push(
    ok('C:\\Users\\me\\AppData\\Local\r\n'),
    ok('/mnt/c/Users/me/AppData/Local\n'),
    ok('C:\\Users\\me\\AppData\\Local\\copy-pasta\\build-0123456789abcdef\\worker.exe\n'),
    ok('C:\\Users\\me\\AppData\\Local\\copy-pasta\\build-0123456789abcdef\\worker.cs\n'),
    ok(''),
    ok('self-test ok\n'),
  )
  return { fake, files, install }
}

describe('the worker installer', () => {
  it('compiles in a new private folder, checks the program and records its hash', async () => {
    const { fake, files, install } = setup()
    files.listing = [
      'worker-abcdef012345.exe',
      'worker-0123456789ab.exe',
      'worker-0123456789ab.cs',
      'build-fedcba9876543210',
      'notes.txt',
    ]
    expect(await install()).toBe(EXE)
    expect(files.made).toEqual([DIR, '/home/me/.config/copy-pasta'])
    expect(files.madeNew).toEqual([WORK])
    expect(files.written.get(`${WORK}/worker.cs`)).toBe('class X {}')
    const [profile, , , , csc, test] = fake.calls
    expect(profile?.file).toBe(POWERSHELL)
    expect(csc?.file).toContain('csc.exe')
    expect(csc?.args).toEqual([
      '/nologo',
      '/target:exe',
      '/optimize',
      '/out:C:\\Users\\me\\AppData\\Local\\copy-pasta\\build-0123456789abcdef\\worker.exe',
      '/r:System.Drawing.dll',
      '/r:System.Web.Extensions.dll',
      'C:\\Users\\me\\AppData\\Local\\copy-pasta\\build-0123456789abcdef\\worker.cs',
    ])
    expect(test).toMatchObject({ file: `${WORK}/worker.exe`, args: ['--self-test'] })
    expect(files.renames).toEqual([[`${WORK}/worker.exe`, EXE]])
    expect(files.secrets.get(RECORD)).toBe('abcdef012345 sum1\n')
    expect(files.removed).toEqual([
      WORK,
      `${DIR}/worker-0123456789ab.exe`,
      `${DIR}/worker-0123456789ab.cs`,
      `${DIR}/build-fedcba9876543210`,
    ])
  })

  it('reuses a program whose hash matches the record, and hashes it again at every start', async () => {
    const { fake, files, install } = setup()
    files.present.add(EXE)
    files.sums.set(EXE, 'sum1')
    files.secrets.set(RECORD, 'abcdef012345 sum1\n')
    expect(await install()).toBe(EXE)
    expect(fake.calls).toHaveLength(2)
    expect(await install()).toBe(EXE)
    expect(fake.calls).toHaveLength(2)
    expect(files.written.size).toBe(0)
    files.sums.set(EXE, 'swapped')
    expect(await install()).toBe(EXE)
    expect(files.removed).toContain(EXE)
    expect(files.written.get(`${WORK}/worker.cs`)).toBe('class X {}')
  })

  it('deletes a program with no record or another hash and builds it again once', async () => {
    const { fake, files, install } = setup()
    files.present.add(EXE)
    files.sums.set(EXE, 'sum2')
    expect(await install()).toBe(EXE)
    expect(files.removed[0]).toBe(EXE)
    expect(fake.calls).toHaveLength(6)
    expect(files.secrets.get(RECORD)).toBe('abcdef012345 sum1\n')
  })

  it('answers nothing when a rebuilt program still does not match', async () => {
    const { files, install } = setup()
    files.present.add(EXE)
    files.sums.set(EXE, 'sum2')
    files.sha256 = async (path) => (path.endsWith('worker.exe') ? 'sum1' : 'other')
    expect(await install()).toBeUndefined()
  })

  it('names the private folder at random', async () => {
    const { fake, files } = setup()
    const install = createInstaller({
      run: fake.run,
      files,
      config: '/home/me/.config/copy-pasta',
      source: 'class X {}',
      hash: 'abcdef012345',
    })
    await install()
    expect(files.madeNew[0]).toMatch(/\/build-[0-9a-f]{16}$/)
    expect(files.madeNew[0]).not.toBe(WORK)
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
    expect(files.removed).toEqual([WORK])
  })

  it('gives up when the new program fails its self-test', async () => {
    const { fake, files, install } = setup()
    fake.results[5] = ok('self-test failed: hash')
    expect(await install()).toBeUndefined()
    expect(files.renames).toEqual([])
    expect(files.secrets.size).toBe(0)
  })

  it('gives up when the run itself fails', async () => {
    const { fake, install } = setup()
    fake.results[0] = new Error('no powershell')
    expect(await install()).toBeUndefined()
  })
})

describe('the real files', () => {
  it('make folders, write, read, hash, rename, list and remove', async () => {
    const root = await scratchDir()
    const dir = join(root, 'a', 'b')
    await nodeFiles.mkdir(dir)
    await nodeFiles.mkdirNew(join(dir, 'new'))
    await expect(nodeFiles.mkdirNew(join(dir, 'new'))).rejects.toThrow()
    await nodeFiles.write(join(dir, 'x.cs'), 'text')
    await expect(nodeFiles.write(join(dir, 'x.cs'), 'other')).rejects.toThrow()
    expect(await nodeFiles.sha256(join(dir, 'x.cs'))).toBe(
      '982d9e3eb996f559e633f4d194def3761d909f5a3b647d1a851fead67c32c9d1',
    )
    await nodeFiles.rename(join(dir, 'x.cs'), join(dir, 'y.cs'))
    expect(await nodeFiles.exists(join(dir, 'y.cs'))).toBe(true)
    expect(await nodeFiles.exists(join(dir, 'x.cs'))).toBe(false)
    expect(await nodeFiles.list(dir)).toEqual(['new', 'y.cs'])
    expect(await nodeFiles.read(join(dir, 'y.cs'))).toBe('text')
    expect(await nodeFiles.read(join(dir, 'none'))).toBeUndefined()
    await nodeFiles.remove(join(dir, 'y.cs'))
    await nodeFiles.remove(join(dir, 'y.cs'))
    await nodeFiles.remove(join(dir, 'new'))
    expect(await readdir(dir)).toEqual([])
  })

  it('keep a secret file private, also over an older one', async () => {
    const root = await scratchDir()
    const path = join(root, 'worker.sha256')
    await writeFile(path, 'old', { mode: 0o644 })
    await nodeFiles.secret(path, 'new')
    expect(await nodeFiles.read(path)).toBe('new')
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })
})
