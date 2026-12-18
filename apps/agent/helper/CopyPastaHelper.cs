// copy-pasta Windows helper. One exe, four modes:
//   service --sid <SID>   the LocalSystem service: serves \\.\pipe\copypasta-helper
//   client                reads one JSON request on stdin, asks the service, prints the reply on stdout
//   worker <job>          started by the service in the console session with a SYSTEM token; does one job
//   --self-test           checks the request rules only; touches no service, pipe, desktop or input
// It is compiled on the laptop with the .NET Framework compiler (C# 5), so no newer syntax.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace CopyPasta
{
  class BadRequest : Exception
  {
    public BadRequest(string message) : base(message) { }
  }

  sealed class Request
  {
    public string Op;
    public int[] Ops;
  }

  // The fixed list of what a caller may ask. The agent checks the same things before it asks.
  static class Rules
  {
    public const int MaxLine = 400000;
    public const int MaxOps = 30000;
    public const int MaxWheel = 120 * 20;
    public const int MaxWaitEach = 1000;
    public const int MaxWaitTotal = 5000;
    const int MOVE = 0, BUTTON = 1, WHEEL = 2, KEY = 3, CHAR = 4, WAIT = 5;
    static readonly HashSet<int> Buttons = new HashSet<int> { 0x2, 0x4, 0x8, 0x10 };
    static readonly HashSet<int> Keys = BuildKeys();

    static HashSet<int> BuildKeys()
    {
      HashSet<int> keys = new HashSet<int> { 0x08, 0x09, 0x0D, 0x1B, 0x20, 0x2E, 0x5B, 0xA0, 0xA2, 0xA4 };
      for (int code = 0x21; code <= 0x28; code++) keys.Add(code);
      for (int code = 0x30; code <= 0x39; code++) keys.Add(code);
      for (int code = 0x41; code <= 0x5A; code++) keys.Add(code);
      for (int code = 0x70; code <= 0x7B; code++) keys.Add(code);
      return keys;
    }

    static int Whole(object value)
    {
      if (value is int) return (int)value;
      if (value is long && (long)value >= int.MinValue && (long)value <= int.MaxValue) return (int)(long)value;
      if (value is decimal && decimal.Truncate((decimal)value) == (decimal)value
          && (decimal)value >= int.MinValue && (decimal)value <= int.MaxValue) return (int)(decimal)value;
      throw new BadRequest("not a whole number");
    }

    public static Request Parse(string json)
    {
      if (json == null || json.Length == 0 || json.Length > MaxLine) throw new BadRequest("size");
      object root;
      try { root = new JavaScriptSerializer { MaxJsonLength = MaxLine }.DeserializeObject(json); }
      catch (Exception) { throw new BadRequest("not json"); }
      Dictionary<string, object> body = root as Dictionary<string, object>;
      if (body == null || !body.ContainsKey("op")) throw new BadRequest("no op");
      string op = body["op"] as string;
      Request request = new Request();
      request.Op = op;
      switch (op)
      {
        case "status":
        case "capture":
        case "unlock":
          if (body.Count != 1) throw new BadRequest("unknown field");
          return request;
        case "input":
          if (body.Count != 2 || !body.ContainsKey("ops")) throw new BadRequest("unknown field");
          object[] list = body["ops"] as object[];
          if (list == null || list.Length < 3 || list.Length > MaxOps || list.Length % 3 != 0) throw new BadRequest("ops");
          int[] ops = new int[list.Length];
          for (int i = 0; i < list.Length; i++) ops[i] = Whole(list[i]);
          CheckOps(ops);
          request.Ops = ops;
          return request;
        default:
          throw new BadRequest("unknown op");
      }
    }

    public static void CheckOps(int[] ops)
    {
      int waited = 0;
      for (int i = 0; i + 2 < ops.Length; i += 3)
      {
        int a = ops[i + 1], b = ops[i + 2];
        switch (ops[i])
        {
          case MOVE:
            if (a < 0 || a > 65535 || b < 0 || b > 65535) throw new BadRequest("move");
            break;
          case BUTTON:
            if (!Buttons.Contains(a) || b != 0) throw new BadRequest("button");
            break;
          case WHEEL:
            if (a < -MaxWheel || a > MaxWheel || a == 0 || b != 0) throw new BadRequest("wheel");
            break;
          case KEY:
            if (!Keys.Contains(a) || b < 0 || b > 3) throw new BadRequest("key");
            break;
          case CHAR:
            if (a < 1 || a > 65535 || b != 0) throw new BadRequest("char");
            break;
          case WAIT:
            if (a < 0 || a > MaxWaitEach || b != 0) throw new BadRequest("wait");
            waited += a;
            if (waited > MaxWaitTotal) throw new BadRequest("wait");
            break;
          default:
            throw new BadRequest("kind");
        }
      }
    }
  }

  static class Paths
  {
    public const string ServiceName = "copypasta-helper";
    public const string PipeName = "copypasta-helper";
    public static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "copy-pasta");
    public static readonly string Jobs = Path.Combine(Data, "jobs");
    public static readonly string Pin = Path.Combine(Data, "pin.dat");
    // The same bytes are in the PowerShell that stores the PIN.
    public static readonly byte[] PinEntropy = Encoding.UTF8.GetBytes("copy-pasta helper pin v1");
  }

  static class Json
  {
    public static string Write(object value)
    {
      return new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.Serialize(value);
    }

    public static string Fail(string code)
    {
      return Write(new Dictionary<string, object> { { "ok", false }, { "code", code } });
    }

    public static string Ok(Dictionary<string, object> fields)
    {
      Dictionary<string, object> all = new Dictionary<string, object> { { "ok", true } };
      foreach (KeyValuePair<string, object> pair in fields) all[pair.Key] = pair.Value;
      return Write(all);
    }
  }

  static class Native
  {
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public int data; public uint flags; public uint time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct HARDWAREINPUT { public uint msg; public ushort lo; public ushort hi; }
    [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
      public int cb; public string reserved; public string desktop; public string title;
      public int x, y, xSize, ySize, xChars, yChars, fill, flags;
      public short showWindow, reserved2; public IntPtr reserved3, stdIn, stdOut, stdErr;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr process; public IntPtr thread; public int processId; public int threadId; }

    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetThreadDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", EntryPoint = "GetUserObjectInformationW", SetLastError = true)]
    static extern bool GetUserObjectInformation(IntPtr handle, int index, byte[] info, uint length, out uint needed);
    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr attributes, int level, int type, out IntPtr copy);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool SetTokenInformation(IntPtr token, int kind, ref uint info, int length);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessAsUser(IntPtr token, string application, string command, IntPtr processAttributes,
      IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string directory,
      ref STARTUPINFO startup, out PROCESS_INFORMATION info);

    static bool Send(INPUT[] inputs) { return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) == inputs.Length; }
    static INPUT Mouse(int dx, int dy, int data, uint flags) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.data = data; i.u.mi.flags = flags; return i; }
    static INPUT Key(ushort vk, ushort scan, uint flags) { INPUT i = new INPUT(); i.type = 1; i.u.ki.vk = vk; i.u.ki.scan = scan; i.u.ki.flags = flags; return i; }

    public static void Aware() { SetProcessDPIAware(); }
    public static int Metric(int index) { return GetSystemMetrics(index); }

    // Moves this thread to the desktop that receives input now (Default, or Winlogon for the lock screen and UAC).
    // Returns its name, or null when there is none.
    public static string AttachInputDesktop()
    {
      IntPtr desktop = OpenInputDesktop(0, false, 0x10000000);
      if (desktop == IntPtr.Zero) return null;
      string name = NameOf(desktop);
      if (!SetThreadDesktop(desktop)) { CloseDesktop(desktop); return null; }
      return name;
    }

    public static string InputDesktopName()
    {
      IntPtr desktop = OpenInputDesktop(0, false, 1);
      if (desktop == IntPtr.Zero) return null;
      try { return NameOf(desktop); } finally { CloseDesktop(desktop); }
    }

    static string NameOf(IntPtr desktop)
    {
      byte[] name = new byte[512]; uint need;
      if (!GetUserObjectInformation(desktop, 2, name, (uint)name.Length, out need) || need < 2 || need > 512) return null;
      return Encoding.Unicode.GetString(name, 0, (int)need - 2);
    }

    // Plays operations the Rules already accepted: three numbers each, kind and two values.
    public static string Play(int[] ops)
    {
      for (int i = 0; i + 2 < ops.Length; i += 3)
      {
        int a = ops[i + 1]; int b = ops[i + 2]; bool ok = true;
        switch (ops[i])
        {
          case 0: ok = Send(new INPUT[] { Mouse(a, b, 0, 0xC001) }); break;
          case 1: ok = Send(new INPUT[] { Mouse(0, 0, 0, (uint)a) }); break;
          case 2: ok = Send(new INPUT[] { Mouse(0, 0, a, 0x800) }); break;
          case 3: ok = Send(new INPUT[] { Key((ushort)a, 0, (uint)b) }); break;
          case 4: ok = Send(new INPUT[] { Key(0, (ushort)a, 4), Key(0, (ushort)a, 6) }); break;
          case 5: Thread.Sleep(a); break;
          default: return "failed";
        }
        if (!ok) return "blocked";
      }
      return "ok";
    }

    // One key press and release by virtual-key code.
    public static bool Tap(ushort vk)
    {
      return Send(new INPUT[] { Key(vk, 0, 0) }) && Send(new INPUT[] { Key(vk, 0, 2) });
    }

    public static bool TypeChar(char c)
    {
      if (c >= '0' && c <= '9') return Tap((ushort)c);
      return Send(new INPUT[] { Key(0, (ushort)c, 4), Key(0, (ushort)c, 6) });
    }

    public static bool Nudge()
    {
      return Send(new INPUT[] { Mouse(1, 0, 0, 0x1) }) && Send(new INPUT[] { Mouse(-1, 0, 0, 0x1) });
    }

    // Starts this exe as `worker <job>` in the active console session, as SYSTEM, on winsta0\default.
    // The worker then follows the input desktop itself. Returns the exit code, or -1 on a timeout, -2 when it cannot start.
    public static int RunWorker(string exe, string job, uint timeoutMs)
    {
      uint session = WTSGetActiveConsoleSessionId();
      if (session == 0xFFFFFFFF) return -2;
      IntPtr own, copy = IntPtr.Zero;
      if (!OpenProcessToken(GetCurrentProcess(), 0x2 | 0x8 | 0x1, out own)) return -2;
      try
      {
        if (!DuplicateTokenEx(own, 0x2000000, IntPtr.Zero, 2, 1, out copy)) return -2;
        if (!SetTokenInformation(copy, 12, ref session, 4)) return -2;
        STARTUPINFO startup = new STARTUPINFO();
        startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        startup.desktop = "winsta0\\default";
        PROCESS_INFORMATION info;
        string command = "\"" + exe + "\" worker " + job;
        if (!CreateProcessAsUser(copy, null, command, IntPtr.Zero, IntPtr.Zero, false, 0x08000000, IntPtr.Zero,
              Path.GetDirectoryName(exe), ref startup, out info)) return -2;
        try
        {
          if (WaitForSingleObject(info.process, timeoutMs) != 0)
          {
            TerminateProcess(info.process, 1);
            WaitForSingleObject(info.process, 2000);
            return -1;
          }
          uint code;
          return GetExitCodeProcess(info.process, out code) ? (int)code : -2;
        }
        finally { CloseHandle(info.process); CloseHandle(info.thread); }
      }
      finally
      {
        CloseHandle(own);
        if (copy != IntPtr.Zero) CloseHandle(copy);
      }
    }
  }

  // The job of a worker: it runs in the user's session on the input desktop and writes one JSON answer.
  static class Worker
  {
    const int MaxJpeg = 700000;

    public static int Work(string job)
    {
      string input = Path.Combine(Paths.Jobs, job + ".in");
      string output = Path.Combine(Paths.Jobs, job + ".out");
      string answer;
      try
      {
        Request request = Rules.Parse(File.ReadAllText(input, Encoding.UTF8));
        Native.Aware();
        answer = Run(request);
      }
      catch (BadRequest) { answer = Json.Fail("bad_request"); }
      catch (Exception) { answer = Json.Fail("failed"); }
      File.WriteAllText(output, answer, new UTF8Encoding(false));
      return 0;
    }

    static string Run(Request request)
    {
      string name = Native.AttachInputDesktop();
      if (name == null) return Json.Fail("no_desktop");
      switch (request.Op)
      {
        case "capture": return Capture(name);
        case "input":
          string state = Native.Play(request.Ops);
          return state == "ok" ? Json.Ok(new Dictionary<string, object>()) : Json.Fail(state);
        case "unlock": return Unlock(name);
        default: return Json.Fail("bad_request");
      }
    }

    static string Capture(string desktop)
    {
      int left = Native.Metric(76), top = Native.Metric(77), width = Native.Metric(78), height = Native.Metric(79);
      if (width < 1 || height < 1) return Json.Fail("no_desktop");
      int outWidth = Math.Min(1600, width);
      int outHeight = Math.Max(1, (int)Math.Round(height * (double)outWidth / width));
      byte[] bytes = null;
      using (Bitmap full = new Bitmap(width, height))
      {
        using (Graphics g = Graphics.FromImage(full)) g.CopyFromScreen(left, top, 0, 0, full.Size);
        using (Bitmap small = new Bitmap(outWidth, outHeight))
        {
          using (Graphics g = Graphics.FromImage(small))
          {
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
            g.DrawImage(full, 0, 0, outWidth, outHeight);
          }
          ImageCodecInfo codec = null;
          foreach (ImageCodecInfo candidate in ImageCodecInfo.GetImageEncoders())
            if (candidate.MimeType == "image/jpeg") { codec = candidate; break; }
          if (codec == null) return Json.Fail("failed");
          foreach (long quality in new long[] { 70, 55, 40 })
          {
            using (EncoderParameters parameters = new EncoderParameters(1))
            using (MemoryStream stream = new MemoryStream())
            {
              parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
              small.Save(stream, codec, parameters);
              bytes = stream.ToArray();
            }
            if (bytes.Length <= MaxJpeg) break;
          }
        }
      }
      if (bytes == null || bytes.Length > MaxJpeg) return Json.Fail("failed");
      Dictionary<string, object> fields = new Dictionary<string, object>();
      fields["desktop"] = desktop;
      fields["left"] = left; fields["top"] = top;
      fields["desktopWidth"] = width; fields["desktopHeight"] = height;
      fields["width"] = outWidth; fields["height"] = outHeight;
      fields["jpeg"] = Convert.ToBase64String(bytes);
      return Json.Ok(fields);
    }

    static bool Running(string name)
    {
      Process[] found = Process.GetProcessesByName(name);
      foreach (Process process in found) process.Dispose();
      return found.Length > 0;
    }

    // Wakes the screen, dismisses the lock curtain and types the stored PIN, then waits for the Default desktop.
    // It types only on the Winlogon desktop with LogonUI running and no UAC prompt (consent.exe) showing.
    // The PIN is read here, held in this process only, cleared after use and never written or logged.
    static string Unlock(string desktop)
    {
      if (desktop == "Default") return Json.Ok(new Dictionary<string, object> { { "unlocked", true }, { "already", true } });
      if (desktop != "Winlogon") return Json.Fail("no_desktop");
      if (Running("consent")) return Json.Fail("uac_prompt");
      if (!Running("LogonUI")) return Json.Fail("no_desktop");
      if (!File.Exists(Paths.Pin)) return Json.Fail("no_pin");
      byte[] pin = null;
      try
      {
        pin = ProtectedData.Unprotect(File.ReadAllBytes(Paths.Pin), Paths.PinEntropy, DataProtectionScope.LocalMachine);
        Native.Nudge();
        Thread.Sleep(300);
        Native.Tap(0x20);
        Thread.Sleep(900);
        Native.Tap(0x08);
        Thread.Sleep(900);
        foreach (char c in Encoding.UTF8.GetString(pin)) Native.TypeChar(c);
        Thread.Sleep(200);
        Native.Tap(0x0D);
      }
      finally
      {
        if (pin != null) Array.Clear(pin, 0, pin.Length);
      }
      for (int waited = 0; waited < 7000; waited += 300)
      {
        Thread.Sleep(300);
        if (Native.InputDesktopName() == "Default")
          return Json.Ok(new Dictionary<string, object> { { "unlocked", true }, { "already", false } });
      }
      return Json.Ok(new Dictionary<string, object> { { "unlocked", false }, { "already", false } });
    }
  }

  sealed class HelperService : ServiceBase
  {
    readonly string sid;
    readonly object turn = new object();
    Thread listener;
    volatile bool stopping;

    public HelperService(string sid)
    {
      this.sid = sid;
      ServiceName = Paths.ServiceName;
      CanStop = true;
    }

    protected override void OnStart(string[] args)
    {
      PrepareData();
      listener = new Thread(Listen);
      listener.IsBackground = true;
      listener.Start();
    }

    protected override void OnStop()
    {
      stopping = true;
      try { using (NamedPipeClientStream wake = new NamedPipeClientStream(".", Paths.PipeName, PipeDirection.InOut)) wake.Connect(500); }
      catch (Exception) { }
    }

    // The folder holds the PIN file and the job files, so only SYSTEM and administrators may enter it.
    static void PrepareData()
    {
      Directory.CreateDirectory(Paths.Jobs);
      DirectorySecurity security = new DirectorySecurity();
      security.SetAccessRuleProtection(true, false);
      InheritanceFlags both = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
      security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
        FileSystemRights.FullControl, both, PropagationFlags.None, AccessControlType.Allow));
      security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
        FileSystemRights.FullControl, both, PropagationFlags.None, AccessControlType.Allow));
      Directory.SetAccessControl(Paths.Data, security);
      foreach (string stale in Directory.GetFiles(Paths.Jobs)) { try { File.Delete(stale); } catch (Exception) { } }
    }

    // Only SYSTEM and the user who installed it may open the pipe.
    PipeSecurity Security()
    {
      PipeSecurity security = new PipeSecurity();
      security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
        PipeAccessRights.FullControl, AccessControlType.Allow));
      security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(sid),
        PipeAccessRights.ReadWrite, AccessControlType.Allow));
      return security;
    }

    void Listen()
    {
      while (!stopping)
      {
        try
        {
          using (NamedPipeServerStream pipe = new NamedPipeServerStream(Paths.PipeName, PipeDirection.InOut, 4,
            PipeTransmissionMode.Byte, PipeOptions.None, 4096, 4096, Security()))
          {
            pipe.WaitForConnection();
            if (stopping) return;
            Serve(pipe);
          }
        }
        catch (Exception) { Thread.Sleep(200); }
      }
    }

    static string ReadLine(Stream stream)
    {
      MemoryStream line = new MemoryStream();
      byte[] one = new byte[1];
      while (line.Length <= Rules.MaxLine)
      {
        if (stream.Read(one, 0, 1) != 1) break;
        if (one[0] == (byte)'\n') break;
        line.WriteByte(one[0]);
      }
      return Encoding.UTF8.GetString(line.ToArray());
    }

    void Serve(NamedPipeServerStream pipe)
    {
      string reply;
      try
      {
        Request request = Rules.Parse(ReadLine(pipe));
        reply = Answer(request);
      }
      catch (BadRequest) { reply = Json.Fail("bad_request"); }
      catch (Exception) { reply = Json.Fail("failed"); }
      byte[] bytes = Encoding.UTF8.GetBytes(reply + "\n");
      pipe.Write(bytes, 0, bytes.Length);
      pipe.Flush();
    }

    string Answer(Request request)
    {
      if (request.Op == "status")
        return Json.Ok(new Dictionary<string, object> { { "pin", File.Exists(Paths.Pin) } });
      // One job at a time: two would fight over the pointer and the keyboard.
      lock (turn)
      {
        string job = Guid.NewGuid().ToString("N");
        string input = Path.Combine(Paths.Jobs, job + ".in");
        string output = Path.Combine(Paths.Jobs, job + ".out");
        try
        {
          File.WriteAllText(input, Request2Json(request), new UTF8Encoding(false));
          uint limit = request.Op == "unlock" ? 13000u : 25000u;
          int code = Native.RunWorker(Process.GetCurrentProcess().MainModule.FileName, job, limit);
          if (code == -2) return Json.Fail("no_session");
          if (code != 0 || !File.Exists(output)) return Json.Fail("failed");
          return File.ReadAllText(output, Encoding.UTF8).Trim();
        }
        finally
        {
          try { File.Delete(input); } catch (Exception) { }
          try { File.Delete(output); } catch (Exception) { }
        }
      }
    }

    static string Request2Json(Request request)
    {
      Dictionary<string, object> body = new Dictionary<string, object>();
      body["op"] = request.Op;
      if (request.Ops != null) body["ops"] = request.Ops;
      return Json.Write(body);
    }
  }

  static class Program
  {
    static int Main(string[] args)
    {
      if (args.Length == 1 && args[0] == "--self-test") return SelfTest.Run();
      if (args.Length == 1 && args[0] == "client") return Client();
      if (args.Length == 2 && args[0] == "worker" && IsJob(args[1])) return Worker.Work(args[1]);
      if (args.Length == 3 && args[0] == "service" && args[1] == "--sid" && IsSid(args[2]))
      {
        ServiceBase.Run(new HelperService(args[2]));
        return 0;
      }
      Console.Error.WriteLine("copy-pasta helper: run it through `copypasta helper`.");
      return 2;
    }

    static bool IsJob(string text)
    {
      if (text.Length != 32) return false;
      foreach (char c in text) if (!Uri.IsHexDigit(c)) return false;
      return true;
    }

    internal static bool IsSid(string text)
    {
      if (text.Length < 9 || text.Length > 184 || !text.StartsWith("S-1-")) return false;
      foreach (char c in text) if (c != 'S' && c != '-' && (c < '0' || c > '9')) return false;
      return true;
    }

    // stdin: one request. stdout: one reply. `unavailable` means the service is not there.
    static int Client()
    {
      string line;
      using (StreamReader reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8))
        line = reader.ReadToEnd().Trim();
      string reply;
      try
      {
        using (NamedPipeClientStream pipe = new NamedPipeClientStream(".", Paths.PipeName, PipeDirection.InOut))
        {
          pipe.Connect(3000);
          byte[] bytes = Encoding.UTF8.GetBytes(line + "\n");
          pipe.Write(bytes, 0, bytes.Length);
          pipe.Flush();
          StringBuilder text = new StringBuilder();
          using (StreamReader answer = new StreamReader(pipe, Encoding.UTF8))
            text.Append(answer.ReadToEnd());
          reply = text.ToString().Trim();
        }
      }
      catch (Exception) { reply = Json.Fail("unavailable"); }
      byte[] output = Encoding.UTF8.GetBytes(reply + "\n");
      using (Stream stdout = Console.OpenStandardOutput()) stdout.Write(output, 0, output.Length);
      return 0;
    }
  }

  static class SelfTest
  {
    static int failures;
    static int checks;

    static void Expect(bool condition, string what)
    {
      checks++;
      if (condition) return;
      failures++;
      Console.WriteLine("FAIL " + what);
    }

    static bool Accepts(string json)
    {
      try { Rules.Parse(json); return true; } catch (BadRequest) { return false; }
    }

    public static int Run()
    {
      Expect(Accepts("{\"op\":\"status\"}"), "status");
      Expect(Accepts("{\"op\":\"capture\"}"), "capture");
      Expect(Accepts("{\"op\":\"unlock\"}"), "unlock");
      Expect(!Accepts("{\"op\":\"unlock\",\"pin\":\"1234\"}"), "no extra field on unlock");
      Expect(!Accepts("{\"op\":\"format\"}"), "unknown op");
      Expect(!Accepts("[]"), "not an object");
      Expect(!Accepts("nonsense"), "not json");
      Expect(!Accepts(""), "empty");
      Expect(Accepts("{\"op\":\"input\",\"ops\":[0,100,200,1,2,0,1,4,0]}"), "move and click");
      Expect(Accepts("{\"op\":\"input\",\"ops\":[3,13,0,3,13,2,4,233,0,2,-120,0,5,60,0]}"), "key, char, wheel, wait");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[0,100,200,1]}"), "ops not in threes");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[]}"), "no ops");
      Expect(!Accepts("{\"op\":\"input\"}"), "input without ops");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[0,65536,0]}"), "move out of range");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[0,-1,0]}"), "move below zero");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[1,3,0]}"), "unknown button flag");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[2,0,0]}"), "zero wheel");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[2,2401,0]}"), "wheel too far");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[3,44,0]}"), "key not in the list");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[3,13,4]}"), "key flags");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[4,0,0]}"), "char zero");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[5,1001,0]}"), "wait too long");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[5,1000,0,5,1000,0,5,1000,0,5,1000,0,5,1000,0,5,1,0]}"), "waits add up");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[9,0,0]}"), "unknown kind");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[0,1.5,0]}"), "fraction");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[\"0\",1,0]}"), "text number");
      Expect(!Accepts("{\"op\":\"input\",\"ops\":[3,13,0],\"x\":1}"), "extra field on input");
      Expect(Program.IsSid("S-1-5-21-1-2-3-1001"), "sid");
      Expect(!Program.IsSid("S-1-5-21; calc"), "sid with text");
      Console.WriteLine(failures == 0 ? "self-test ok " + checks : "self-test failed " + failures);
      return failures == 0 ? 0 : 1;
    }
  }
}
