# DeskDeck Windows helper.
# Started once by the agent. Reads one JSON request per line on stdin and writes one JSON reply
# per line on stdout:   {"id":1,"cmd":"snapshot"}  ->  {"id":1,"ok":true,"result":{...}}
# Commands: snapshot {keepAwake: while plugged in}, keys {vks:int[]}, volume {command,value}, mic {command}, power {command: lock|sleep|screenOff},
#           copy {b64: UTF-8 text in base64}, art

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

$source = @'
using System;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Threading;

namespace DeskDeck {
  [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr notify);
    int UnregisterControlChangeNotify(IntPtr notify);
    int GetChannelCount(out uint count);
    int SetMasterVolumeLevel(float levelDb, ref Guid context);
    int SetMasterVolumeLevelScalar(float level, ref Guid context);
    int GetMasterVolumeLevel(out float levelDb);
    int GetMasterVolumeLevelScalar(out float level);
    int SetChannelVolumeLevel(uint channel, float levelDb, ref Guid context);
    int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
    int GetChannelVolumeLevel(uint channel, out float levelDb);
    int GetChannelVolumeLevelScalar(uint channel, out float level);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  }

  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
  }

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class MMDeviceEnumeratorCom { }

  public static class Native {
    const int RENDER = 0, CAPTURE = 1, ROLE_CONSOLE = 0, CLSCTX_ALL = 23;
    static IMMDeviceEnumerator enumerator;

    static IAudioEndpointVolume Endpoint(int flow) {
      if (enumerator == null) enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
      IMMDevice device;
      if (enumerator.GetDefaultAudioEndpoint(flow, ROLE_CONSOLE, out device) != 0 || device == null) return null;
      try {
        Guid iid = typeof(IAudioEndpointVolume).GUID;
        object volume;
        if (device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out volume) != 0) return null;
        return (IAudioEndpointVolume)volume;
      } finally {
        Marshal.ReleaseComObject(device);
      }
    }

    // Returns 0..100, or -1 when there is no output device.
    public static int GetVolume() {
      var ep = Endpoint(RENDER);
      if (ep == null) return -1;
      try { float v; ep.GetMasterVolumeLevelScalar(out v); return (int)Math.Round(v * 100); }
      finally { Marshal.ReleaseComObject(ep); }
    }

    public static void SetVolume(int percent) {
      var ep = Endpoint(RENDER);
      if (ep == null) throw new InvalidOperationException("no audio output device");
      try {
        Guid ctx = Guid.Empty;
        float v = Math.Max(0, Math.Min(100, percent)) / 100f;
        Marshal.ThrowExceptionForHR(ep.SetMasterVolumeLevelScalar(v, ref ctx));
        if (v > 0) ep.SetMute(false, ref ctx);
      } finally { Marshal.ReleaseComObject(ep); }
    }

    // flow 0 = speakers, 1 = microphone. Returns 1 muted, 0 not muted, -1 no device.
    public static int GetMute(int flow) {
      var ep = Endpoint(flow);
      if (ep == null) return -1;
      try { bool m; ep.GetMute(out m); return m ? 1 : 0; }
      finally { Marshal.ReleaseComObject(ep); }
    }

    public static bool SetMute(int flow, int mode) { // mode: 0 unmute, 1 mute, 2 toggle
      var ep = Endpoint(flow);
      if (ep == null) throw new InvalidOperationException(flow == CAPTURE ? "no microphone found" : "no audio output device");
      try {
        bool current; ep.GetMute(out current);
        bool next = mode == 2 ? !current : mode == 1;
        Guid ctx = Guid.Empty;
        Marshal.ThrowExceptionForHR(ep.SetMute(next, ref ctx));
        return next;
      } finally { Marshal.ReleaseComObject(ep); }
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
  $volume = [DeskDeck.Native]::GetVolume()
  $muted = [DeskDeck.Native]::GetMute(0)
  $mic = [DeskDeck.Native]::GetMute(1)
  return @{
    media   = Get-Media
    audio   = @{
      volume   = $(if ($volume -lt 0) { $null } else { $volume })
      muted    = $(if ($muted -lt 0) { $null } else { $muted -eq 1 })
      micMuted = $(if ($mic -lt 0) { $null } else { $mic -eq 1 })
    }
    net     = @{ rx = [double]$net[0]; tx = [double]$net[1] }
    battery = Get-Battery
  }
}

function Invoke-Volume($req) {
  $current = [DeskDeck.Native]::GetVolume()
  $step = 5
  if ($null -ne $req.step) { $step = [int]$req.step }
  switch ($req.command) {
    'up'         { [DeskDeck.Native]::SetVolume($current + $step) }
    'down'       { [DeskDeck.Native]::SetVolume($current - $step) }
    'set'        { [DeskDeck.Native]::SetVolume([int]$req.value) }
    'toggleMute' { [void][DeskDeck.Native]::SetMute(0, 2) }
    default      { throw "unknown volume command '$($req.command)'" }
  }
}

function Invoke-Mic($req) {
  switch ($req.command) {
    'toggle' { [void][DeskDeck.Native]::SetMute(1, 2) }
    'mute'   { [void][DeskDeck.Native]::SetMute(1, 1) }
    'unmute' { [void][DeskDeck.Native]::SetMute(1, 0) }
    default  { throw "unknown mic command '$($req.command)'" }
  }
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
      # Windows knows where Pictures is, also when OneDrive took it over.
      'pictures' { $result = [Environment]::GetFolderPath('MyPictures') }
      'snapshot' { $result = Get-Snapshot $req.args }
      'keys'     { [DeskDeck.Native]::Combo([int[]]$req.args.vks) }
      'volume'   { Invoke-Volume $req.args }
      'mic'      { Invoke-Mic $req.args }
      'power'    { Invoke-Power $req.args }
      'copy'     { Set-ClipboardText $req.args }
      'art'      { $result = Get-Art }
      'ping'     { $result = 'pong' }
      default    { throw "unknown command '$($req.cmd)'" }
    }
    Send @{ id = $id; ok = $true; result = $result }
  } catch {
    Send @{ id = $id; ok = $false; error = $_.Exception.Message }
  }
}
