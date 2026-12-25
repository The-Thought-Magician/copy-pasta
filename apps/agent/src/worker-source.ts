import { createHash } from 'node:crypto'

// The long-lived Windows worker, compiled once with the .NET Framework compiler (C# 5, so no newer syntax).
// One JSON request per line on stdin, one JSON reply per line on stdout; it quits when stdin closes.
// `--self-test` checks the request rules and the hash only: no capture, no input, no monitor lookup.
// The text is raw: no backticks and no dollar-brace in it.
export const WORKER_SOURCE = String.raw`
using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace CopyPastaWorker
{
  sealed class Monitor
  {
    public int Left, Top, Width, Height, Dpi;
    public bool Primary;
  }

  static class Native
  {
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int size; public RECT monitor; public RECT work; public uint flags; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public int data; public uint flags; public uint time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct HARDWAREINPUT { public uint msg; public ushort lo; public ushort hi; }
    [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
    delegate bool MonitorProc(IntPtr monitor, IntPtr dc, IntPtr rect, IntPtr data);

    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorProc proc, IntPtr data);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int kind, out uint x, out uint y);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", EntryPoint = "GetUserObjectInformationW", SetLastError = true)] static extern bool GetUserObjectInformation(IntPtr handle, int index, byte[] info, uint length, out uint needed);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr handle);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll")] static extern short GetKeyState(int key);
    [DllImport("user32.dll", EntryPoint = "VkKeyScanExW")] static extern short VkKeyScanEx(ushort unit, IntPtr layout);
    [DllImport("user32.dll", EntryPoint = "MapVirtualKeyExW")] static extern uint MapVirtualKeyEx(uint code, uint kind, IntPtr layout);
    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("wtsapi32.dll", EntryPoint = "WTSQuerySessionInformationW")] static extern bool WTSQuerySessionInformation(IntPtr server, uint session, int infoClass, out IntPtr buffer, out uint bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr memory);

    static bool Send(INPUT[] inputs) { return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) == inputs.Length; }
    static INPUT Mouse(int dx, int dy, int data, uint flags) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.data = data; i.u.mi.flags = flags; return i; }
    static INPUT Key(ushort vk, ushort scan, uint flags) { INPUT i = new INPUT(); i.type = 1; i.u.ki.vk = vk; i.u.ki.scan = scan; i.u.ki.flags = flags; return i; }

    // Per-monitor aware, so that sizes are real pixels on every monitor; the older call when Windows lacks it.
    public static void Aware()
    {
      try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch (EntryPointNotFoundException) { }
      SetProcessDPIAware();
    }

    public static int Metric(int index) { return GetSystemMetrics(index); }

    public static string Desktop()
    {
      IntPtr h = OpenInputDesktop(0, false, 1);
      if (h == IntPtr.Zero) { return Marshal.GetLastWin32Error() == 5 ? "locked" : "nodesktop"; }
      try
      {
        byte[] name = new byte[256]; uint need;
        if (!GetUserObjectInformation(h, 2, name, (uint)name.Length, out need) || need < 2 || need > 256) { return "nodesktop"; }
        return Encoding.Unicode.GetString(name, 0, (int)need - 2) == "Default" ? "ok" : "locked";
      }
      finally { CloseDesktop(h); }
    }

    // The primary monitor first, then the others from left to right: number 1 is the main one.
    public static List<Monitor> Monitors()
    {
      List<Monitor> list = new List<Monitor>();
      MonitorProc proc = delegate(IntPtr handle, IntPtr dc, IntPtr rect, IntPtr data)
      {
        MONITORINFO info = new MONITORINFO();
        info.size = Marshal.SizeOf(typeof(MONITORINFO));
        if (!GetMonitorInfo(handle, ref info)) return true;
        Monitor m = new Monitor();
        m.Left = info.monitor.left; m.Top = info.monitor.top;
        m.Width = info.monitor.right - info.monitor.left; m.Height = info.monitor.bottom - info.monitor.top;
        m.Primary = (info.flags & 1) != 0;
        m.Dpi = 96;
        try { uint x, y; if (GetDpiForMonitor(handle, 0, out x, out y) == 0 && x > 0) m.Dpi = (int)x; } catch (DllNotFoundException) { } catch (EntryPointNotFoundException) { }
        list.Add(m);
        return true;
      };
      EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, proc, IntPtr.Zero);
      list.Sort(delegate(Monitor a, Monitor b)
      {
        if (a.Primary != b.Primary) return a.Primary ? -1 : 1;
        if (a.Left != b.Left) return a.Left.CompareTo(b.Left);
        return a.Top.CompareTo(b.Top);
      });
      return list;
    }

    // True when the foreground window is a Linux program drawn by WSLg (the process msrdc): Weston ignores
    // Unicode key events. Gives the keyboard layout of its thread. Never throws.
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

    // The real key for one UTF-16 unit, with 256 added when Shift must be held; 0 when it has no key that is
    // plain or Shift alone, or the key is a dead key. Caps Lock flips Shift for letters.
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

    // The clock-and-picture lock screen is on the Default desktop, so ask whether the session is locked.
    public static bool SessionLocked()
    {
      IntPtr buffer;
      uint bytes;
      if (!WTSQuerySessionInformation(IntPtr.Zero, WTSGetActiveConsoleSessionId(), 25, out buffer, out bytes)) return false;
      try { return bytes >= 20 && Marshal.ReadInt32(buffer, 0) == 1 && Marshal.ReadInt32(buffer, 16) == 0; }
      finally { WTSFreeMemory(buffer); }
    }

    // Three numbers an operation: 0 move (0 to 65535 over the virtual desktop), 1 mouse button flags, 2 wheel,
    // 3 key (code, flags: 1 extended, 2 up), 4 one UTF-16 unit, 5 wait in milliseconds.
    public static string Play(int[] ops)
    {
      int linux = -1;
      IntPtr layout = IntPtr.Zero;
      for (int i = 0; i + 2 < ops.Length; i += 3)
      {
        int a = ops[i + 1]; int b = ops[i + 2]; bool ok = true;
        switch (ops[i])
        {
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

  static class Json
  {
    static readonly JavaScriptSerializer Serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

    public static string Write(object value) { return Serializer.Serialize(value); }
    public static object Read(string text) { return Serializer.DeserializeObject(text); }
    public static string Fail(string code) { return Write(new Dictionary<string, object> { { "ok", false }, { "code", code } }); }

    public static string Ok(Dictionary<string, object> fields)
    {
      Dictionary<string, object> all = new Dictionary<string, object> { { "ok", true } };
      foreach (KeyValuePair<string, object> pair in fields) all[pair.Key] = pair.Value;
      return Write(all);
    }
  }

  static class Rules
  {
    public const int MaxJpeg = 700000;
    public const int MaxOps = 30000;
    public const int MaxWait = 5000;

    // Each operation is three whole numbers of a kind that Play knows, and no wait is long.
    public static bool GoodOps(int[] ops)
    {
      if (ops.Length % 3 != 0 || ops.Length > MaxOps) return false;
      for (int i = 0; i < ops.Length; i += 3)
      {
        if (ops[i] < 0 || ops[i] > 5) return false;
        if (ops[i] == 5 && (ops[i + 1] < 0 || ops[i + 1] > MaxWait)) return false;
      }
      return true;
    }

    // FNV-1a over the bytes of a small copy of the screen: the same picture gives the same text.
    public static string Hash(byte[] bytes)
    {
      ulong h = 14695981039346656037UL;
      foreach (byte b in bytes) { h ^= b; h *= 1099511628211UL; }
      return h.ToString("x16");
    }

    public static int Whole(Dictionary<string, object> request, string name, int fallback)
    {
      object value;
      if (!request.TryGetValue(name, out value) || value == null) return fallback;
      return Convert.ToInt32(value);
    }
  }

  static class Shots
  {
    static byte[] Thumb(Bitmap full)
    {
      using (Bitmap tiny = new Bitmap(64, 36, PixelFormat.Format24bppRgb))
      {
        using (Graphics g = Graphics.FromImage(tiny))
        {
          g.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g.PixelOffsetMode = PixelOffsetMode.Half;
          g.DrawImage(full, new Rectangle(0, 0, 64, 36), 0, 0, full.Width, full.Height, GraphicsUnit.Pixel);
        }
        BitmapData data = tiny.LockBits(new Rectangle(0, 0, 64, 36), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        try
        {
          byte[] bytes = new byte[64 * 3 * 36];
          for (int row = 0; row < 36; row++) Marshal.Copy(new IntPtr(data.Scan0.ToInt64() + (long)row * data.Stride), bytes, row * 64 * 3, 64 * 3);
          return bytes;
        }
        finally { tiny.UnlockBits(data); }
      }
    }

    static byte[] Encode(Bitmap picture, int quality)
    {
      ImageCodecInfo codec = null;
      foreach (ImageCodecInfo candidate in ImageCodecInfo.GetImageEncoders())
        if (candidate.MimeType == "image/jpeg") { codec = candidate; break; }
      if (codec == null) return null;
      byte[] bytes = null;
      for (int q = quality; ; q -= 15)
      {
        using (EncoderParameters parameters = new EncoderParameters(1))
        using (MemoryStream stream = new MemoryStream())
        {
          parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)Math.Max(q, 20));
          picture.Save(stream, codec, parameters);
          bytes = stream.ToArray();
        }
        if (bytes.Length <= Rules.MaxJpeg || q <= 25) break;
      }
      return bytes.Length <= Rules.MaxJpeg ? bytes : null;
    }

    public static string Monitors()
    {
      List<object> list = new List<object>();
      int id = 1;
      foreach (Monitor m in Native.Monitors())
      {
        Dictionary<string, object> item = new Dictionary<string, object>();
        item["id"] = id; item["left"] = m.Left; item["top"] = m.Top; item["width"] = m.Width; item["height"] = m.Height;
        item["primary"] = m.Primary; item["dpi"] = m.Dpi;
        list.Add(item);
        id++;
      }
      if (list.Count == 0) return Json.Fail("no_desktop");
      Dictionary<string, object> fields = new Dictionary<string, object>();
      fields["monitors"] = list;
      return Json.Ok(fields);
    }

    public static string Capture(Dictionary<string, object> request)
    {
      string state = Native.Desktop();
      if (state != "ok") return Json.Fail(state);
      int vLeft = Native.Metric(76), vTop = Native.Metric(77), vWidth = Native.Metric(78), vHeight = Native.Metric(79);
      if (vWidth < 1 || vHeight < 1) return Json.Fail("no_desktop");
      int left = vLeft, top = vTop, width = vWidth, height = vHeight;
      int which = Rules.Whole(request, "monitor", 0);
      if (which > 0)
      {
        List<Monitor> all = Native.Monitors();
        if (which > all.Count) return Json.Fail("no_monitor");
        Monitor m = all[which - 1];
        left = m.Left; top = m.Top; width = m.Width; height = m.Height;
      }
      int quality = Math.Min(90, Math.Max(20, Rules.Whole(request, "quality", 70)));
      int maxWidth = Math.Min(1600, Math.Max(320, Rules.Whole(request, "maxWidth", 1600)));
      object since;
      request.TryGetValue("since", out since);
      using (Bitmap full = new Bitmap(width, height, PixelFormat.Format32bppRgb))
      {
        using (Graphics g = Graphics.FromImage(full)) g.CopyFromScreen(left, top, 0, 0, full.Size);
        string hash = Rules.Hash(Thumb(full));
        Dictionary<string, object> fields = new Dictionary<string, object>();
        fields["hash"] = hash;
        if (since is string && (string)since == hash) { fields["same"] = true; return Json.Ok(fields); }
        int outWidth = Math.Min(maxWidth, width);
        int outHeight = Math.Max(1, (int)Math.Round(height * (double)outWidth / width));
        byte[] bytes;
        if (outWidth == width) bytes = Encode(full, quality);
        else
        {
          using (Bitmap small = new Bitmap(outWidth, outHeight, PixelFormat.Format32bppRgb))
          {
            using (Graphics g = Graphics.FromImage(small))
            {
              g.InterpolationMode = InterpolationMode.HighQualityBicubic;
              g.DrawImage(full, 0, 0, outWidth, outHeight);
            }
            bytes = Encode(small, quality);
          }
        }
        if (bytes == null) return Json.Fail("failed");
        fields["left"] = vLeft; fields["top"] = vTop; fields["desktopWidth"] = vWidth; fields["desktopHeight"] = vHeight;
        fields["areaLeft"] = left; fields["areaTop"] = top; fields["areaWidth"] = width; fields["areaHeight"] = height;
        fields["width"] = outWidth; fields["height"] = outHeight;
        fields["jpeg"] = Convert.ToBase64String(bytes);
        return Json.Ok(fields);
      }
    }
  }

  static class Program
  {
    static int[] Numbers(object value)
    {
      IEnumerable list = value as IEnumerable;
      if (list == null || value is string) return null;
      List<int> numbers = new List<int>();
      foreach (object item in list) numbers.Add(Convert.ToInt32(item));
      return numbers.ToArray();
    }

    public static string Handle(string line)
    {
      Dictionary<string, object> request;
      try { request = Json.Read(line) as Dictionary<string, object>; }
      catch (Exception) { return Json.Fail("bad_request"); }
      if (request == null) return Json.Fail("bad_request");
      try
      {
        object op;
        request.TryGetValue("op", out op);
        switch (op as string)
        {
          case "ping": return Json.Ok(new Dictionary<string, object>());
          case "monitors": return Shots.Monitors();
          case "capture": return Shots.Capture(request);
          case "front":
          {
            string seen = Native.Desktop();
            if (seen == "ok" && Native.SessionLocked()) seen = "locked";
            if (seen != "ok") return Json.Fail(seen);
            IntPtr layout;
            Dictionary<string, object> fields = new Dictionary<string, object>();
            fields["linux"] = Native.LinuxWindow(out layout);
            return Json.Ok(fields);
          }
          case "input":
          {
            object raw;
            request.TryGetValue("ops", out raw);
            int[] ops = Numbers(raw);
            if (ops == null || !Rules.GoodOps(ops)) return Json.Fail("bad_request");
            string state = Native.Desktop();
            if (state != "ok") return Json.Fail(state);
            string played = Native.Play(ops);
            return played == "ok" ? Json.Ok(new Dictionary<string, object>()) : Json.Fail(played);
          }
          default: return Json.Fail("bad_request");
        }
      }
      catch (Exception) { return Json.Fail("failed"); }
    }

    static int SelfTest()
    {
      List<string> failures = new List<string>();
      if (Rules.Hash(new byte[] { 1, 2, 3 }) != "d0aa6218672cf5ab") failures.Add("hash");
      if (!Rules.GoodOps(new int[] { 0, 1, 2, 5, 100, 0 })) failures.Add("good ops");
      if (Rules.GoodOps(new int[] { 0, 1 })) failures.Add("short ops");
      if (Rules.GoodOps(new int[] { 6, 0, 0 })) failures.Add("unknown kind");
      if (Rules.GoodOps(new int[] { 5, 60000, 0 })) failures.Add("long wait");
      if (Handle("{\"op\":\"ping\"}") != "{\"ok\":true}") failures.Add("ping");
      if (Handle("nonsense") != "{\"ok\":false,\"code\":\"bad_request\"}") failures.Add("bad json");
      if (Handle("{\"op\":\"nothing\"}") != "{\"ok\":false,\"code\":\"bad_request\"}") failures.Add("unknown op");
      if (Handle("{\"op\":\"input\",\"ops\":[9,0,0]}") != "{\"ok\":false,\"code\":\"bad_request\"}") failures.Add("bad input");
      if (failures.Count > 0) { Console.WriteLine("self-test failed: " + string.Join(", ", failures.ToArray())); return 1; }
      Console.WriteLine("self-test ok");
      return 0;
    }

    static int Main(string[] args)
    {
      if (args.Length == 1 && args[0] == "--self-test") return SelfTest();
      Native.Aware();
      StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
      StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
      output.NewLine = "\n";
      output.AutoFlush = true;
      for (string line = input.ReadLine(); line != null; line = input.ReadLine())
      {
        if (line.Length == 0) continue;
        output.WriteLine(Handle(line));
      }
      return 0;
    }
  }
}
`

// The program's name carries this, so a changed source is built again and an unchanged one is reused.
export const WORKER_HASH = createHash('sha256').update(WORKER_SOURCE).digest('hex').slice(0, 12)
