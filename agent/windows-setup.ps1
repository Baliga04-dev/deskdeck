# The part of DeskDeck's install that needs an administrator, once. Started by install.ts; Windows asks you first.
#   1. Fixed addresses: this PC keeps them next to whatever the router hands out, so the phone's address never changes.
#   2. Two scheduled tasks: one starts DeskDeck when Windows starts (even at the lock screen), one the moment you sign in.
# Run it with -Remove to undo both. DeskDeck itself never runs as administrator.
param(
  [string]$Report,
  [string]$Addresses = '',
  [string]$Node = '',
  [string]$Service = '',
  [string]$User = '',
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$notes = New-Object System.Collections.Generic.List[string]
$SIGN_IN = 'DeskDeck'
$START_UP = 'DeskDeck before sign-in'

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

function Register-Deck([string]$name, [string]$about, [string]$triggers, [string]$logon, [string]$arguments) {
  $sid = (New-Object Security.Principal.NTAccount $User).Translate([Security.Principal.SecurityIdentifier]).Value
  $esc = { param($s) [Security.SecurityElement]::Escape($s) }
  $xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>$(& $esc $about)</Description></RegistrationInfo>
  <Triggers>$triggers</Triggers>
  <Principals><Principal id="Author"><UserId>$sid</UserId><LogonType>$logon</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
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
    <Command>$(& $esc $Node)</Command>
    <Arguments>$(& $esc "`"$Service`" $arguments")</Arguments>
    <WorkingDirectory>$(& $esc (Split-Path (Split-Path $Service)))</WorkingDirectory>
  </Exec></Actions>
</Task>
"@
  Register-ScheduledTask -TaskName $name -Xml $xml -Force | Out-Null
  # You may look at it and start it; only an administrator may change it.
  $scheduler = New-Object -ComObject Schedule.Service
  $scheduler.Connect()
  $scheduler.GetFolder('\').GetTask($name).SetSecurityDescriptor("D:P(A;;FA;;;BA)(A;;FA;;;SY)(A;;GRGX;;;$sid)", 0)
}

try {
  if ($Remove) {
    foreach ($name in $SIGN_IN, $START_UP) { Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue }
    foreach ($address in ($Addresses -split ',' | Where-Object { $_ })) {
      Get-NetIPAddress -IPAddress $address -ErrorAction SilentlyContinue | Where-Object PrefixOrigin -eq 'Manual' | Remove-NetIPAddress -Confirm:$false
    }
  } else {
    $wanted = @($Addresses -split ',' | Where-Object { $_ })
    if ($wanted.Count) { Set-Addresses $wanted }
    Register-Deck $SIGN_IN 'Starts DeskDeck the moment you sign in.' `
      "<LogonTrigger><UserId>$([Security.SecurityElement]::Escape($User))</UserId></LogonTrigger>" 'InteractiveToken' '--background --take-over'
    # Windows' fast start-up resumes instead of booting, which a boot trigger misses; the Kernel-Boot event comes with both.
    $query = [Security.SecurityElement]::Escape("<QueryList><Query Id=""0"" Path=""System""><Select Path=""System"">*[System[Provider[@Name='Microsoft-Windows-Kernel-Boot'] and EventID=27]]</Select></Query></QueryList>")
    Register-Deck $START_UP 'Answers the phone from the moment Windows starts until you sign in.' `
      "<BootTrigger /><EventTrigger><Subscription>$query</Subscription></EventTrigger>" 'S4U' '--before-sign-in'
  }
  Finish $true
} catch {
  $notes.Add($_.Exception.Message)
  Finish $false
}
