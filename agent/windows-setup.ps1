# The part of DeskDeck's install that needs an administrator, once. Started by install.ts; Windows asks you first.
#   1. Fixed addresses: this PC keeps them next to whatever the router hands out, so the phone's address never changes.
#   2. Two scheduled tasks: one starts DeskDeck the moment you sign in, with your normal rights, and looks
#      every five minutes whether it is still there. The other shows the
#      phone a "your PC is on" page (waiting.ts) from the moment Windows starts until then. That one runs as Windows'
#      Local Service account, and its file goes to Program Files, where only an administrator can change it.
# Run it with -Remove to undo all of it. Nothing of DeskDeck ever runs as administrator.
param(
  [string]$Report,
  [string]$Addresses = '',
  [string]$Node = '',
  [string]$Service = '',
  [string]$User = '',
  [int]$Port = 8765,
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$notes = New-Object System.Collections.Generic.List[string]
$SIGN_IN = 'DeskDeck'
$START_UP = 'DeskDeck before sign-in'
$PROTECTED = Join-Path $env:ProgramFiles 'DeskDeck'

function Finish($ok) {
  @{ ok = $ok; notes = @($notes) } | ConvertTo-Json -Compress | Set-Content -LiteralPath $Report -Encoding UTF8
}

function Set-Addresses([string[]]$wanted) {
  $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1
  if (-not $route) { $notes.Add('No network connection, so the fixed address was not set. Connect to your Wi-Fi and run this again.'); return }
  $index = $route.InterfaceIndex
  $own = Get-NetIPAddress -InterfaceIndex $index -AddressFamily IPv4 | Where-Object PrefixOrigin -eq 'Dhcp' | Select-Object -First 1
  if (-not $own) { $notes.Add('This network gives out no automatic address, so its address is already fixed.'); return }
  $network = $own.IPAddress -replace '\.\d+$', '.'
  if ($own.PrefixLength -ne 24) { $notes.Add("This network is a /$($own.PrefixLength), not a home /24: no fixed address was set."); return }

  # Keeps the automatic address working, here and on every other network.
  netsh interface ipv4 set interface $index dhcpstaticipcoexistence=enabled | Out-Null
  foreach ($address in $wanted) {
    if (-not $address.StartsWith($network)) { $notes.Add("$address does not belong to this network ($($network)x): skipped."); continue }
    if (-not (Get-NetIPAddress -InterfaceIndex $index -IPAddress $address -ErrorAction SilentlyContinue)) {
      $said = netsh interface ipv4 add address $index $address 255.255.255.0 skipassource=true store=persistent 2>&1 | Out-String
      if ($LASTEXITCODE -ne 0) { $notes.Add("$address could not be added: $($said.Trim())"); continue }
    }
    # Windows asks the network whether anyone else has it before using it.
    for ($i = 0; $i -lt 40; $i++) {
      $state = "$((Get-NetIPAddress -InterfaceIndex $index -IPAddress $address -ErrorAction SilentlyContinue).AddressState)"
      if ($state -and $state -ne 'Tentative') { break }
      Start-Sleep -Milliseconds 250
    }
    if ($state -ne 'Preferred') { $notes.Add("$address is taken by another device ($state).") }
  }
}

function Get-Sid { (New-Object Security.Principal.NTAccount $User).Translate([Security.Principal.SecurityIdentifier]).Value }

function Register-Deck([string]$name, [string]$about, [string]$triggers, [string]$principal, [string]$script, [string]$arguments, [switch]$Windowless) {
  $esc = { param($s) [Security.SecurityElement]::Escape($s) }
  # A console program started on your desktop gets a window; conhost --headless gives it none.
  $command = if ($Windowless) { Join-Path $env:SystemRoot 'System32\conhost.exe' } else { $Node }
  $line = if ($Windowless) { "--headless `"$Node`" `"$script`" $arguments" } else { "`"$script`" $arguments" }
  $xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>$(& $esc $about)</Description></RegistrationInfo>
  <Triggers>$triggers</Triggers>
  <Principals><Principal id="Author">$principal<RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
  </Settings>
  <Actions Context="Author"><Exec>
    <Command>$(& $esc $command)</Command>
    <Arguments>$(& $esc $line)</Arguments>
    <WorkingDirectory>$(& $esc (Split-Path $script))</WorkingDirectory>
  </Exec></Actions>
</Task>
"@
  Register-ScheduledTask -TaskName $name -Xml $xml -Force | Out-Null
  # You may look at it, start it and end it; only an administrator may change it.
  $scheduler = New-Object -ComObject Schedule.Service
  $scheduler.Connect()
  $scheduler.GetFolder('\').GetTask($name).SetSecurityDescriptor("D:P(A;;FA;;;BA)(A;;FA;;;SY)(A;;GRGX;;;$(Get-Sid))", 0)
}

try {
  if ($Remove) {
    foreach ($name in $SIGN_IN, $START_UP) { Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue }
    foreach ($address in ($Addresses -split ',' | Where-Object { $_ })) {
      Get-NetIPAddress -IPAddress $address -ErrorAction SilentlyContinue | Where-Object PrefixOrigin -eq 'Manual' | Remove-NetIPAddress -Confirm:$false
    }
    Remove-Item -LiteralPath (Join-Path $PROTECTED 'waiting.ts') -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $PROTECTED -ErrorAction SilentlyContinue
  } else {
    $wanted = @($Addresses -split ',' | Where-Object { $_ })
    if ($wanted.Count) { Set-Addresses $wanted }
    Register-Deck $SIGN_IN 'Starts DeskDeck the moment you sign in, and again within five minutes if it ever stops.' `
      "<LogonTrigger><UserId>$([Security.SecurityElement]::Escape($User))</UserId></LogonTrigger><TimeTrigger><Repetition><Interval>PT5M</Interval></Repetition><StartBoundary>2026-01-01T00:00:00</StartBoundary></TimeTrigger>" `
      "<UserId>$(Get-Sid)</UserId><LogonType>InteractiveToken</LogonType>" $Service '--background' -Windowless

    $page = Join-Path $PROTECTED 'waiting.ts'
    New-Item -ItemType Directory -Path $PROTECTED -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'waiting.ts') -Destination $page -Force
    # Windows' fast start-up resumes instead of booting, which a boot trigger misses; the Kernel-Boot event comes with both.
    $query = [Security.SecurityElement]::Escape("<QueryList><Query Id=""0"" Path=""System""><Select Path=""System"">*[System[Provider[@Name='Microsoft-Windows-Kernel-Boot'] and EventID=27]]</Select></Query></QueryList>")
    Register-Deck $START_UP 'Tells the phone the PC is on, from the moment Windows starts until you sign in.' `
      "<BootTrigger /><EventTrigger><Subscription>$query</Subscription></EventTrigger>" '<UserId>S-1-5-19</UserId>' $page "$Port"
  }
  Finish $true
} catch {
  $notes.Add($_.Exception.Message)
  Finish $false
}
