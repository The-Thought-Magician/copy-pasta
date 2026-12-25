// The Windows calls behind the screen and the input features, compiled by PowerShell with Add-Type.
// No apostrophes and no line comments: the source goes into a single-quoted, single-line PowerShell string.
const SOURCE = `
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class CpWin {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public int data; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct HARDWAREINPUT { public uint msg; public ushort lo; public ushort hi; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll", EntryPoint = "GetUserObjectInformationW", SetLastError = true)] static extern bool GetUserObjectInformation(IntPtr handle, int index, byte[] info, uint length, out uint needed);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr handle);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("user32.dll")] static extern short GetKeyState(int key);
  [DllImport("user32.dll", EntryPoint = "VkKeyScanExW")] static extern short VkKeyScanEx(ushort unit, IntPtr layout);
  [DllImport("user32.dll", EntryPoint = "MapVirtualKeyExW")] static extern uint MapVirtualKeyEx(uint code, uint kind, IntPtr layout);
  static bool Send(INPUT[] inputs) { return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) == inputs.Length; }
  static INPUT Mouse(int dx, int dy, int data, uint flags) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.data = data; i.u.mi.flags = flags; return i; }
  static INPUT Key(ushort vk, ushort scan, uint flags) { INPUT i = new INPUT(); i.type = 1; i.u.ki.vk = vk; i.u.ki.scan = scan; i.u.ki.flags = flags; return i; }
  public static bool LinuxWindow(out IntPtr layout)
  {
    layout = IntPtr.Zero;
    try
    {
      IntPtr window = GetForegroundWindow();
      if (window == IntPtr.Zero) return false;
      uint id;
      uint thread = GetWindowThreadProcessId(window, out id);
      if (thread == 0 || id == 0) return false;
      using (System.Diagnostics.Process owner = System.Diagnostics.Process.GetProcessById((int)id))
      {
        if (!string.Equals(owner.ProcessName, "msrdc", StringComparison.OrdinalIgnoreCase)) return false;
      }
      layout = GetKeyboardLayout(thread);
      return true;
    }
    catch (Exception) { return false; }
  }
  public static int PickKey(ushort unit, IntPtr layout, bool caps)
  {
    if (unit < 0x20) return 0;
    int found = VkKeyScanEx(unit, layout) & 0xFFFF;
    int vk = found & 0xFF;
    int mods = found >> 8;
    if (mods > 1 || vk == 0xFF) return 0;
    if ((MapVirtualKeyEx((uint)vk, 2, layout) & 0x80000000) != 0) return 0;
    bool shift = mods == 1;
    if (caps && char.ToUpperInvariant((char)unit) != char.ToLowerInvariant((char)unit)) shift = !shift;
    return shift ? vk | 256 : vk;
  }
  static bool Press(int key, IntPtr layout)
  {
    ushort vk = (ushort)(key & 0xFF);
    ushort scan = (ushort)MapVirtualKeyEx(vk, 0, layout);
    ushort held = (ushort)MapVirtualKeyEx(0xA0, 0, layout);
    bool shift = (key & 256) != 0;
    bool ok = true;
    try
    {
      if (shift) ok = Send(new INPUT[] { Key(0xA0, held, 0) });
      if (ok) ok = Send(new INPUT[] { Key(vk, scan, 0), Key(vk, scan, 2) });
    }
    finally
    {
      if (shift && !Send(new INPUT[] { Key(0xA0, held, 2) })) ok = false;
    }
    return ok;
  }
  public static int InputSize() { return Marshal.SizeOf(typeof(INPUT)); }
  public static bool Aware() { return SetProcessDPIAware(); }
  public static int Metric(int index) { return GetSystemMetrics(index); }
  public static string Desktop() {
    IntPtr h = OpenInputDesktop(0, false, 1);
    if (h == IntPtr.Zero) { return Marshal.GetLastWin32Error() == 5 ? "locked" : "nodesktop"; }
    try {
      byte[] name = new byte[256]; uint need;
      if (!GetUserObjectInformation(h, 2, name, (uint)name.Length, out need) || need < 2 || need > 256) { return "nodesktop"; }
      return System.Text.Encoding.Unicode.GetString(name, 0, (int)need - 2) == "Default" ? "ok" : "locked";
    } finally { CloseDesktop(h); }
  }
  public static string Play(int[] ops) {
    int linux = -1;
    IntPtr layout = IntPtr.Zero;
    for (int i = 0; i + 2 < ops.Length; i += 3) {
      int a = ops[i + 1]; int b = ops[i + 2]; bool ok = true;
      switch (ops[i]) {
        case 0: ok = Send(new INPUT[] { Mouse(a, b, 0, 0xC001) }); break;
        case 1: ok = Send(new INPUT[] { Mouse(0, 0, 0, (uint)a) }); break;
        case 2: ok = Send(new INPUT[] { Mouse(0, 0, a, 0x800) }); break;
        case 3: ok = Send(new INPUT[] { Key((ushort)a, 0, (uint)b) }); break;
        case 4:
          if (linux < 0) linux = LinuxWindow(out layout) ? 1 : 0;
          int key = linux == 1 ? PickKey((ushort)a, layout, (GetKeyState(0x14) & 1) != 0) : 0;
          ok = key != 0 ? Press(key, layout) : Send(new INPUT[] { Key(0, (ushort)a, 4), Key(0, (ushort)a, 6) });
          break;
        case 5: Thread.Sleep(a); break;
        default: return "bad";
      }
      if (!ok) { return "blocked"; }
    }
    return "ok";
  }
}
`

export const NATIVE_SOURCE = SOURCE.trim().replace(/\s*\n\s*/g, ' ')

// The statement that compiles it. Run it once per script.
export const ADD_NATIVE = `Add-Type -TypeDefinition '${NATIVE_SOURCE}'`

// Every script starts with these: compile, become DPI aware so that sizes are real pixels, then check
// that a person can see the desktop. The script prints `locked` or `nodesktop` and stops when they cannot.
export const DESKTOP_CHECK = [
  ADD_NATIVE,
  '[void][CpWin]::Aware()',
  '$state = [CpWin]::Desktop()',
  "if ($state -ne 'ok') { [Console]::Out.WriteLine($state); exit 0 }",
]
