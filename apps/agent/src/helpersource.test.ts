import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The C# cannot run here, so these read its source for the rules that keep a user from taking the helper over.
const source = readFileSync(new URL('../helper/CopyPastaHelper.cs', import.meta.url), 'utf8')
const body = (from: string, to: string) =>
  source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))

describe('the helper source: files', () => {
  it('makes and checks its folder before using it, and removes a link itself', () => {
    const prepare = body('public static void PrepareFolder', 'public static byte[] ReadPlain')
    expect(prepare).toContain('if (Directory.Exists(path) && IsLink(path)) Directory.Delete(path);')
    expect(prepare.indexOf('CreateDirectory(path, Locked())')).toBeLessThan(
      prepare.indexOf('CheckFolder(path)'),
    )
    expect(prepare.indexOf('CheckFolder(path)')).toBeLessThan(prepare.indexOf('SetAccessControl'))
  })

  it('refuses a folder that is a link or is owned by anyone but SYSTEM or the administrators', () => {
    const check = body('public static void CheckFolder', 'public static void PrepareFolder')
    expect(check).toContain('IsLink(path)')
    expect(check).toContain('TrustedOwner')
    expect(source).toContain('owner.Equals(SystemSid) || owner.Equals(AdminsSid)')
    expect(source).toContain('(File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0')
  })

  it('reads the data folder only through ReadPlain, which checks the folder and refuses links', () => {
    const read = body('public static byte[] ReadPlain', 'public static bool HasPlain')
    expect(read).toContain('CheckFolder(Path.GetDirectoryName(path))')
    expect(read).toContain('IsLink(path)')
    expect(source).not.toMatch(/File\.ReadAll(Bytes|Text)/)
    expect(source).not.toMatch(/File\.WriteAll/)
  })

  it('writes job and answer files as new files with their ACL given at creation', () => {
    const write = body('public static void WriteNew', 'static FileSecurity Owned')
    expect(write).toContain('FileMode.CreateNew')
    expect(write).toContain('Owned()')
  })

  it('does not delete through a link in the jobs folder', () => {
    const prepare = body('static void PrepareData', '// SYSTEM may do everything')
    expect(prepare).toContain('Secure.PrepareFolder(Paths.Data)')
    expect(prepare).toContain('Secure.PrepareFolder(Paths.Jobs)')
    expect(prepare).toContain('Directory.GetFileSystemEntries(Paths.Jobs)')
    expect(prepare).toContain(
      'if (Secure.IsLink(stale) && Directory.Exists(stale)) Directory.Delete(stale);',
    )
    expect(prepare).not.toContain('recursive')
    expect(prepare).not.toContain(', true)')
  })

  it('decrypts with a random extra secret from a file, not one in the source', () => {
    expect(source).toContain(
      'ProtectedData.Unprotect(Secure.ReadPlain(Paths.Pin), Secure.ReadPlain(Paths.PinEntropy)',
    )
    expect(source).not.toContain('copy-pasta helper pin v1')
  })
})

describe('the helper source: the pipe', () => {
  it('makes the first instance with FILE_FLAG_FIRST_PIPE_INSTANCE and stops the service when that fails', () => {
    expect(source).toContain('uint mode = 0x3 | (first ? 0x00080000u : 0u);')
    expect(source).toContain('if (handle.IsInvalid) throw new Win32Exception')
    const start = body('protected override void OnStart', 'protected override void OnStop')
    expect(start.indexOf('PrepareData()')).toBeLessThan(
      start.indexOf('Native.MakePipe(security, true)'),
    )
    expect(start.indexOf('Native.MakePipe(security, true)')).toBeLessThan(
      start.indexOf('listener.Start()'),
    )
  })

  it('refuses remote clients and keeps an instance waiting: the next one is made before the connected one is served', () => {
    expect(source).toContain('CreateNamedPipe(')
    expect(source).toContain('0x8, 8, 4096')
    const listen = body('void Listen()', 'NamedPipeServerStream Reopen()')
    expect(listen.indexOf('next = Reopen()')).toBeLessThan(listen.indexOf('QueueUserWorkItem'))
    expect(listen).not.toContain('new NamedPipeServerStream(Paths.PipeName')
    expect(source).not.toContain('new NamedPipeServerStream(Paths.PipeName')
  })

  it('gives the user no right to create pipe instances, only to read and write', () => {
    const acl = body('PipeSecurity Security()', 'void Listen()')
    expect(acl).toContain(
      'PipeAccessRights.ReadWrite | PipeAccessRights.Synchronize, AccessControlType.Allow',
    )
    expect(acl).toContain('PipeAccessRights.CreateNewInstance, AccessControlType.Deny')
  })

  it('connects with Identification and checks who serves the pipe before it sends anything', () => {
    const client = body('static int Client()', 'static class SelfTest')
    expect(client).toContain('TokenImpersonationLevel.Identification')
    expect(client.indexOf('Native.ServerIsHelper(pipe)')).toBeLessThan(
      client.indexOf('pipe.Write('),
    )
    expect(client).toContain('catch (Exception) { reply = Json.Fail("unavailable"); }')
  })

  it('accepts a server only if it is the running process of the copypasta-helper service', () => {
    const check = body('public static bool ServerIsHelper', 'static bool Send(INPUT[] inputs)')
    expect(check).toContain('GetNamedPipeServerProcessId')
    expect(check).toContain('OpenService(manager, Paths.ServiceName, 0x4)')
    expect(check).toContain('BitConverter.ToUInt32(status, 4) == 4')
    expect(check).toContain('BitConverter.ToUInt32(status, 28) == pid')
    expect(check).not.toContain('OpenProcess')
  })
})

describe('the helper source: unlock', () => {
  it('reads the lock state from Windows at byte 16 of WTSSessionInfoEx, and is unlocked only when it says so', () => {
    const check = body(
      'public static bool SessionLocked()',
      'public static string InputDesktopName()',
    )
    expect(check).toContain('WTSGetActiveConsoleSessionId(), 25,')
    expect(check).toContain('Marshal.ReadInt32(buffer, 16) == 0')
    expect(check).toContain('WTSFreeMemory(buffer)')
  })

  it('clears the lock curtain on the Default desktop before it looks for the sign-in screen', () => {
    const unlock = body('static string Unlock(string desktop)', 'sealed class HelperService')
    expect(unlock).toContain('if (desktop == "Default" && !Native.SessionLocked())')
    expect(unlock.indexOf('desktop = Native.AttachInputDesktop();')).toBeLessThan(
      unlock.indexOf('if (desktop != "Winlogon") return Json.Fail("no_desktop");'),
    )
    expect(unlock).toContain('Native.InputDesktopName() == "Default" && !Native.SessionLocked()')
  })
})
