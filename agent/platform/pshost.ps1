# DeskDeck Windows helper.
# Started once by the agent. Reads one JSON request per line on stdin and writes one JSON reply
# per line on stdout:   {"id":1,"cmd":"snapshot"}  ->  {"id":1,"ok":true,"result":{...}}
# Commands: snapshot {keepAwake: while plugged in}, keys {vks:int[]}, volume {command,value}, mic {command,value}, power {command: lock|sleep|screenOff},
#           copy {b64: UTF-8 text in base64}, art, mixer, mixer-set {exes:string[], volume?, muted?}

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace DeskDeck {
  // COM finds a method by its place in the interface, so each of these starts with the first one and keeps the order of
  // Windows' own headers (mmdeviceapi.h, endpointvolume.h, audiopolicy.h, audioclient.h). A wrong order crashes this helper.
  // PreserveSig: a failure comes back as a number. Without it .NET throws, and a PC without a mic would report no sound at all.
  [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
    [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
    [PreserveSig] int GetChannelCount(out uint count);
    [PreserveSig] int SetMasterVolumeLevel(float levelDb, ref Guid context);
    [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid context);
    [PreserveSig] int GetMasterVolumeLevel(out float levelDb);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
    [PreserveSig] int SetChannelVolumeLevel(uint channel, float levelDb, ref Guid context);
    [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
    [PreserveSig] int GetChannelVolumeLevel(uint channel, out float levelDb);
    [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  }

  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
  }

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class MMDeviceEnumeratorCom { }

  // The first two methods are those of IAudioSessionManager, which this one extends.
  [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 {
    [PreserveSig] int GetAudioSessionControl(IntPtr session, uint flags, out IntPtr control);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr session, uint flags, out IntPtr volume);
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
    [PreserveSig] int RegisterSessionNotification(IntPtr notify);
    [PreserveSig] int UnregisterSessionNotification(IntPtr notify);
    [PreserveSig] int RegisterDuckNotification([MarshalAs(UnmanagedType.LPWStr)] string session, IntPtr notify);
    [PreserveSig] int UnregisterDuckNotification(IntPtr notify);
  }

  [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
  }

  // The first nine methods are those of IAudioSessionControl, which this one extends.
  [Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid context);
    [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
    [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid context);
    [PreserveSig] int GetGroupingParam(out Guid group);
    [PreserveSig] int SetGroupingParam(ref Guid group, ref Guid context);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr notify);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr notify);
    [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetProcessId(out uint pid);
    [PreserveSig] int IsSystemSoundsSession();
    [PreserveSig] int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool optOut);
  }

  [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISimpleAudioVolume {
    [PreserveSig] int SetMasterVolume(float level, ref Guid context);
    [PreserveSig] int GetMasterVolume(out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  // One stream of sound a program has open. A program can have several, from several processes.
  public class SoundSession {
    public string Exe;
    public string Description;
    public int Volume;
    public bool Muted;
  }

  public static class Native {
    const int RENDER = 0, CAPTURE = 1, ROLE_CONSOLE = 0, CLSCTX_ALL = 23;
    static IMMDeviceEnumerator enumerator;

    static IMMDevice DefaultDevice(int flow) {
      if (enumerator == null) enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
      IMMDevice device;
      return enumerator.GetDefaultAudioEndpoint(flow, ROLE_CONSOLE, out device) == 0 ? device : null;
    }

    static float Scalar(int percent) {
      return Math.Max(0, Math.Min(100, percent)) / 100f;
    }

    static IAudioEndpointVolume Endpoint(int flow) {
      IMMDevice device = DefaultDevice(flow);
      if (device == null) return null;
      try {
        Guid iid = typeof(IAudioEndpointVolume).GUID;
        object volume;
        if (device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out volume) != 0) return null;
        return (IAudioEndpointVolume)volume;
      } finally {
        Marshal.ReleaseComObject(device);
      }
    }

    // flow 0 = speakers, 1 = microphone. Returns 0..100, or -1 when there is no such device.
    public static int GetVolume(int flow) {
      var ep = Endpoint(flow);
      if (ep == null) return -1;
      try { float v; return ep.GetMasterVolumeLevelScalar(out v) == 0 ? (int)Math.Round(v * 100) : -1; }
      finally { Marshal.ReleaseComObject(ep); }
    }

    // Turning the speakers up also unmutes them. A muted mic stays muted: only its own key may open it.
    public static void SetVolume(int flow, int percent) {
      var ep = Endpoint(flow);
      if (ep == null) throw new InvalidOperationException(flow == CAPTURE ? "no microphone found" : "no audio output device");
      try {
        Guid ctx = Guid.Empty;
        float v = Scalar(percent);
        Marshal.ThrowExceptionForHR(ep.SetMasterVolumeLevelScalar(v, ref ctx));
        if (v > 0 && flow == RENDER) ep.SetMute(false, ref ctx);
      } finally { Marshal.ReleaseComObject(ep); }
    }

    // flow 0 = speakers, 1 = microphone. Returns 1 muted, 0 not muted, -1 no device.
    public static int GetMute(int flow) {
      var ep = Endpoint(flow);
      if (ep == null) return -1;
      try { bool m; return ep.GetMute(out m) != 0 ? -1 : m ? 1 : 0; }
      finally { Marshal.ReleaseComObject(ep); }
    }

    public static bool SetMute(int flow, int mode) { // mode: 0 unmute, 1 mute, 2 toggle
      var ep = Endpoint(flow);
      if (ep == null) throw new InvalidOperationException(flow == CAPTURE ? "no microphone found" : "no audio output device");
      try {
        bool current;
        Marshal.ThrowExceptionForHR(ep.GetMute(out current));
        bool next = mode == 2 ? !current : mode == 1;
        Guid ctx = Guid.Empty;
        Marshal.ThrowExceptionForHR(ep.SetMute(next, ref ctx));
        return next;
      } finally { Marshal.ReleaseComObject(ep); }
    }

    // ---- each program's own volume, as in Windows' volume mixer ----
    // No program is opened for this, because an anti-cheat may object: which program a sound belongs to comes from
    // Windows' list of running processes, and its proper name from the file on disk.

    const int SESSION_EXPIRED = 2;
    const uint SNAPSHOT_PROCESSES = 2;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ProcessEntry {
      public uint Size;
      public uint Usage;
      public uint Id;
      public IntPtr HeapId;
      public uint ModuleId;
      public uint Threads;
      public uint ParentId;
      public int Priority;
      public uint Flags;
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Exe;
    }

    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint QueryDosDeviceW(string drive, StringBuilder target, uint max);

    static readonly Dictionary<string, string> descriptions = new Dictionary<string, string>();

    // Every running process and its file name without ".exe".
    static Dictionary<uint, string> RunningPrograms() {
      var found = new Dictionary<uint, string>();
      IntPtr snapshot = CreateToolhelp32Snapshot(SNAPSHOT_PROCESSES, 0);
      if (snapshot == new IntPtr(-1)) return found;
      try {
        var entry = new ProcessEntry();
        entry.Size = (uint)Marshal.SizeOf(typeof(ProcessEntry));
        for (bool more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry)) {
          string exe = entry.Exe;
          if (exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) exe = exe.Substring(0, exe.Length - 4);
          found[entry.Id] = exe;
        }
      } finally { CloseHandle(snapshot); }
      return found;
    }

    // A session's id reads "{device}|\Device\HarddiskVolume3\...\Spotify.exe%b{...}". Returns the middle part, or null.
    public static string PathInSessionId(string id) {
      if (id == null) return null;
      int start = id.IndexOf('|') + 1;
      int end = id.LastIndexOf("%b", StringComparison.Ordinal);
      return start > 0 && end > start && id[start] == '\\' ? id.Substring(start, end - start) : null;
    }

    // "\Device\HarddiskVolume3\Games\x.exe" -> "D:\Games\x.exe", or null.
    static string DrivePath(string devicePath) {
      foreach (string root in Environment.GetLogicalDrives()) {
        var target = new StringBuilder(512);
        if (QueryDosDeviceW(root.TrimEnd('\\'), target, 512) == 0) continue;
        string device = target.ToString() + "\\";
        if (devicePath.StartsWith(device, StringComparison.OrdinalIgnoreCase)) return root + devicePath.Substring(device.Length);
      }
      return null;
    }

    // What a program's file calls itself, e.g. "Counter-Strike 2", or "". Read once for each program.
    static string Describe(string exe, IAudioSessionControl2 session) {
      string known;
      if (descriptions.TryGetValue(exe, out known)) return known;
      string text = "";
      try {
        string id;
        string path = session.GetSessionIdentifier(out id) == 0 ? PathInSessionId(id) : null;
        string file = path == null ? null : DrivePath(path);
        if (file != null) text = (FileVersionInfo.GetVersionInfo(file).FileDescription ?? "").Trim();
      } catch (Exception) { } // a missing or locked file: the program's own name will do
      descriptions[exe] = text;
      return text;
    }

    delegate void SessionVisitor(string exe, object session);

    // Calls back for every session on the default speakers, but not for Windows' own sounds and those of programs that ended.
    static void EachSession(SessionVisitor visit) {
      IMMDevice device = DefaultDevice(RENDER);
      if (device == null) return;
      object manager = null;
      IAudioSessionEnumerator sessions = null;
      try {
        Guid iid = typeof(IAudioSessionManager2).GUID;
        if (device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out manager) != 0) return;
        int count;
        if (((IAudioSessionManager2)manager).GetSessionEnumerator(out sessions) != 0 || sessions.GetCount(out count) != 0) return;
        Dictionary<uint, string> programs = null;
        for (int i = 0; i < count; i++) {
          object session = null;
          try {
            if (sessions.GetSession(i, out session) != 0 || session == null) continue;
            var control = (IAudioSessionControl2)session;
            int state;
            uint pid;
            string exe;
            if (control.GetState(out state) != 0 || state == SESSION_EXPIRED) continue;
            if (control.IsSystemSoundsSession() == 0) continue; // 0 = yes, 1 = no
            if (control.GetProcessId(out pid) < 0 || pid == 0) continue; // above 0 = shared by several processes, and still right
            if (programs == null) programs = RunningPrograms();
            if (programs.TryGetValue(pid, out exe)) visit(exe, session);
          } finally { if (session != null) Marshal.ReleaseComObject(session); }
        }
      } finally {
        if (sessions != null) Marshal.ReleaseComObject(sessions);
        if (manager != null) Marshal.ReleaseComObject(manager);
        Marshal.ReleaseComObject(device);
      }
    }

    public static SoundSession[] Sessions() {
      var found = new List<SoundSession>();
      EachSession((exe, session) => {
        var volume = (ISimpleAudioVolume)session;
        float level;
        bool muted;
        if (volume.GetMasterVolume(out level) != 0 || volume.GetMute(out muted) != 0) return;
        found.Add(new SoundSession {
          Exe = exe, Description = Describe(exe, (IAudioSessionControl2)session), Volume = (int)Math.Round(level * 100), Muted = muted
        });
      });
      return found.ToArray();
    }

    // Sets every session of these programs. percent -1 and mute -1 leave that as it is. Returns how many sessions there were.
    public static int SetSessions(string[] exes, int percent, int mute) {
      int count = 0;
      EachSession((exe, session) => {
        if (Array.FindIndex(exes, e => string.Equals(e, exe, StringComparison.OrdinalIgnoreCase)) < 0) return;
        var volume = (ISimpleAudioVolume)session;
        Guid ctx = Guid.Empty;
        if (percent >= 0) Marshal.ThrowExceptionForHR(volume.SetMasterVolume(Scalar(percent), ref ctx));
        if (mute >= 0) Marshal.ThrowExceptionForHR(volume.SetMute(mute == 1, ref ctx));
        count++;
      });
      return count;
    }

    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);

    static bool Extended(int vk) {
      switch (vk) {
        case 0x21: case 0x22: case 0x23: case 0x24: case 0x25: case 0x26: case 0x27: case 0x28:
        case 0x2D: case 0x2E: case 0x5B: case 0x5C: case 0x5D: case 0x6F: case 0x90: case 0xA3: case 0xA5:
          return true;
      }
      return vk >= 0xA6 && vk <= 0xB7;
    }

    public static void Combo(int[] vks) {
      foreach (int vk in vks) keybd_event((byte)vk, (byte)MapVirtualKey((uint)vk, 0), Extended(vk) ? 1u : 0u, UIntPtr.Zero);
      Thread.Sleep(25);
      for (int i = vks.Length - 1; i >= 0; i--) {
        int vk = vks[i];
        keybd_event((byte)vk, (byte)MapVirtualKey((uint)vk, 0), (Extended(vk) ? 1u : 0u) | 2u, UIntPtr.Zero);
      }
    }

    [DllImport("user32.dll", SetLastError = true)] static extern bool LockWorkStation();
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("powrprof.dll", SetLastError = true)] static extern bool SetSuspendState(bool hibernate, bool forceCritical, bool disableWakeEvent);

    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);

    // Counts for this thread until it changes or the helper ends. The screen may still go off; only idle sleep is held back.
    public static void KeepAwake(bool on) {
      SetThreadExecutionState(on ? 0x80000001u : 0x80000000u);
    }

    public static void Lock() {
      if (!LockWorkStation()) throw new InvalidOperationException("Windows would not lock (error " + Marshal.GetLastWin32Error() + ")");
    }

    // SC_MONITORPOWER 2 = off. Posted, not sent, so a hung window cannot block the helper.
    public static void ScreenOff() {
      PostMessage((IntPtr)0xFFFF, 0x0112, (IntPtr)0xF170, (IntPtr)2);
    }

    // Sleep after a moment, on a background thread, so the reply reaches the phone first.
    // If Windows refuses (some Modern Standby laptops have no classic sleep), the screen goes off
    // instead, which is what their own power button does.
    public static void Sleep() {
      var t = new Thread(() => {
        Thread.Sleep(400);
        if (!SetSuspendState(false, false, false)) ScreenOff();
      });
      t.IsBackground = true;
      t.Start();
    }

    static bool IsVirtual(NetworkInterface ni) {
      string text = (ni.Name ?? "") + " " + (ni.Description ?? "");
      foreach (string word in new[] { "vEthernet", "Virtual", "Hyper-V", "WSL", "Loopback", "VMware", "VirtualBox", "Bluetooth" }) {
        if (text.IndexOf(word, StringComparison.OrdinalIgnoreCase) >= 0) return true;
      }
      return false;
    }

    // Total bytes received and sent on physical adapters since they came up.
    public static long[] NetBytes() {
      long rx = 0, tx = 0;
      foreach (var ni in NetworkInterface.GetAllNetworkInterfaces()) {
        if (ni.OperationalStatus != OperationalStatus.Up) continue;
        if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback || ni.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
        if (IsVirtual(ni)) continue;
        try { var s = ni.GetIPStatistics(); rx += s.BytesReceived; tx += s.BytesSent; } catch { }
      }
      return new long[] { rx, tx };
    }
  }
}
'@

Add-Type -TypeDefinition $source -Language CSharp
Add-Type -AssemblyName System.Windows.Forms

# ---- Media (WinRT GlobalSystemMediaTransportControls) ----
$script:mediaManager = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
  [void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  [void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
  [void][Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $script:mediaManager = $null
} catch {
  [Console]::Error.WriteLine("media session API unavailable: $($_.Exception.Message)")
}

function Await($operation, [Type]$resultType, [int]$timeoutMs = 1500) {
  $task = $script:asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
  if (-not $task.Wait($timeoutMs)) { throw "timed out" }
  return $task.Result
}

function Get-MediaManager {
  if ($null -eq $script:mediaManager -and $null -ne $script:asTask) {
    $script:mediaManager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) `
      ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]) 5000
  }
  return $script:mediaManager
}

# Where the song is, as the app last said, or $null: some apps never say. Not worth losing the song's name over.
function Get-Timeline($session) {
  try {
    $t = $session.GetTimelineProperties()
    $duration = ($t.EndTime - $t.StartTime).TotalSeconds
    if ($duration -le 0) { return $null }
    return @{
      position = [Math]::Round(($t.Position - $t.StartTime).TotalSeconds, 1)
      duration = [Math]::Round($duration, 1)
      at       = $t.LastUpdatedTime.ToUnixTimeMilliseconds()
    }
  } catch {
    return $null
  }
}

function Get-Media {
  try {
    $manager = Get-MediaManager
    if ($null -eq $manager) { return $null }
    $session = $manager.GetCurrentSession()
    if ($null -eq $session) { return $null }
    $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    return @{
      title    = [string]$props.Title
      artist   = [string]$props.Artist
      album    = [string]$props.AlbumTitle
      app      = [string]$session.SourceAppUserModelId
      status   = $session.GetPlaybackInfo().PlaybackStatus.ToString()
      timeline = Get-Timeline $session
    }
  } catch {
    return $null
  }
}

# The cover of what is playing, as base64, or $null. Apps hand it out as a stream.
function Get-Art {
  try {
    $manager = Get-MediaManager
    if ($null -eq $manager) { return $null }
    $session = $manager.GetCurrentSession()
    if ($null -eq $session) { return $null }
    $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    if ($null -eq $props.Thumbnail) { return $null }
    $stream = Await ($props.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    $memory = New-Object System.IO.MemoryStream
    try {
      [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream).CopyTo($memory)
      return [Convert]::ToBase64String($memory.ToArray())
    } finally {
      $memory.Dispose()
      $stream.Dispose()
    }
  } catch {
    return $null
  }
}

function Set-ClipboardText($req) {
  $text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$req.b64))
  # Another app may hold the clipboard for a moment: try for half a second.
  [System.Windows.Forms.Clipboard]::SetDataObject($text, $true, 10, 50)
}

function Get-Battery {
  $power = [System.Windows.Forms.SystemInformation]::PowerStatus
  if (($power.BatteryChargeStatus -band [System.Windows.Forms.BatteryChargeStatus]::NoSystemBattery) -ne 0) { return $null }
  if ($power.BatteryChargeStatus -eq [System.Windows.Forms.BatteryChargeStatus]::Unknown) { return $null }
  return @{
    percent  = [int][Math]::Round($power.BatteryLifePercent * 100)
    charging = ($power.PowerLineStatus -eq [System.Windows.Forms.PowerLineStatus]::Online)
  }
}

$script:awake = $false
function Set-Awake([bool]$wanted) {
  $plugged = [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus -eq [System.Windows.Forms.PowerLineStatus]::Online
  $on = $wanted -and $plugged
  if ($on -ne $script:awake) { [DeskDeck.Native]::KeepAwake($on); $script:awake = $on }
}

function Get-Snapshot($req) {
  Set-Awake ([bool]$req.keepAwake)
  $net = [DeskDeck.Native]::NetBytes()
  $volume = [DeskDeck.Native]::GetVolume(0)
  $muted = [DeskDeck.Native]::GetMute(0)
  $mic = [DeskDeck.Native]::GetMute(1)
  $micVolume = [DeskDeck.Native]::GetVolume(1)
  return @{
    media   = Get-Media
    audio   = @{
      volume    = $(if ($volume -lt 0) { $null } else { $volume })
      muted     = $(if ($muted -lt 0) { $null } else { $muted -eq 1 })
      micMuted  = $(if ($mic -lt 0) { $null } else { $mic -eq 1 })
      micVolume = $(if ($micVolume -lt 0) { $null } else { $micVolume })
    }
    net     = @{ rx = [double]$net[0]; tx = [double]$net[1] }
    battery = Get-Battery
  }
}

function Invoke-Volume($req) {
  $current = [DeskDeck.Native]::GetVolume(0)
  $step = 5
  if ($null -ne $req.step) { $step = [int]$req.step }
  switch ($req.command) {
    'up'         { [DeskDeck.Native]::SetVolume(0, $current + $step) }
    'down'       { [DeskDeck.Native]::SetVolume(0, $current - $step) }
    'set'        { [DeskDeck.Native]::SetVolume(0, [int]$req.value) }
    'toggleMute' { [void][DeskDeck.Native]::SetMute(0, 2) }
    default      { throw "unknown volume command '$($req.command)'" }
  }
}

function Invoke-Mic($req) {
  switch ($req.command) {
    'toggle' { [void][DeskDeck.Native]::SetMute(1, 2) }
    'mute'   { [void][DeskDeck.Native]::SetMute(1, 1) }
    'unmute' { [void][DeskDeck.Native]::SetMute(1, 0) }
    'set'    { [DeskDeck.Native]::SetVolume(1, [int]$req.value) }
    default  { throw "unknown mic command '$($req.command)'" }
  }
}

# Inside a table, because PowerShell unpacks a bare list of one, or none, on its way out of a function.
function Get-Mixer {
  return @{
    sessions = @([DeskDeck.Native]::Sessions() | ForEach-Object {
        @{ exe = $_.Exe; description = $_.Description; volume = $_.Volume; muted = $_.Muted }
      })
  }
}

function Set-Mixer($req) {
  $volume = $(if ($null -eq $req.volume) { -1 } else { [int]$req.volume })
  $mute = $(if ($null -eq $req.muted) { -1 } elseif ($req.muted) { 1 } else { 0 })
  return @{ sessions = [DeskDeck.Native]::SetSessions([string[]]@($req.exes), $volume, $mute) }
}

function Invoke-Power($req) {
  switch ($req.command) {
    'lock'      { [DeskDeck.Native]::Lock() }
    'sleep'     { [DeskDeck.Native]::Sleep() }
    'screenOff' { [DeskDeck.Native]::ScreenOff() }
    default     { throw "unknown power command '$($req.command)'" }
  }
}

function Send($message) {
  [Console]::Out.WriteLine(($message | ConvertTo-Json -Compress -Depth 6))
  [Console]::Out.Flush()
}

Send @{ ready = $true }

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -eq '') { continue }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    $result = $null
    switch ($req.cmd) {
      'snapshot'  { $result = Get-Snapshot $req.args }
      'keys'      { [DeskDeck.Native]::Combo([int[]]$req.args.vks) }
      'volume'    { Invoke-Volume $req.args }
      'mic'       { Invoke-Mic $req.args }
      'power'     { Invoke-Power $req.args }
      'copy'      { Set-ClipboardText $req.args }
      'art'       { $result = Get-Art }
      # Windows knows where Pictures is, also when OneDrive took it over.
      'pictures'  { $result = [Environment]::GetFolderPath('MyPictures') }
      'mixer'     { $result = Get-Mixer }
      'mixer-set' { $result = Set-Mixer $req.args }
      'ping'      { $result = 'pong' }
      default     { throw "unknown command '$($req.cmd)'" }
    }
    Send @{ id = $id; ok = $true; result = $result }
  } catch {
    Send @{ id = $id; ok = $false; error = $_.Exception.Message }
  }
}
