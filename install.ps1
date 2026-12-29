# Installs or updates Housecall: two services, and a task that starts the chat app when you sign in. Run it again to update.
# The network side and the screen host live where only administrators can change them, because they can act on admin prompts and the lock screen.
# Works from the release zip, or from the source folder after "npm ci" and "cargo build --release" in host. Kept to what Windows PowerShell 5.1 understands.
param(
  [switch]$Remove,
  [switch]$Quiet, # don't open the page or wait for a key at the end
  [string]$For = [Security.Principal.WindowsIdentity]::GetCurrent().Name # whose files and Claude login the chats use
)
$ErrorActionPreference = 'Stop'
$from = $PSScriptRoot; $to = "$env:ProgramFiles\Housecall"; $data = "$env:ProgramData\Housecall"
$names = 'HousecallWeb', 'HousecallScreen'; $task = 'Housecall chats'

$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  # the administrator who says yes can be another account, so the name of this one goes along
  $line = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -For `"$For`""
  if ($Remove) { $line += ' -Remove' }; if ($Quiet) { $line += ' -Quiet' }
  $p = Start-Process powershell.exe -Verb RunAs -ArgumentList $line -PassThru -Wait
  exit $p.ExitCode
}
trap { Write-Host "`nHousecall was not installed. $_" -ForegroundColor Red; if (-not $Quiet) { Read-Host 'Press Enter to close' }; exit 1 }

function Invoke-Tool {
  param($File, [Parameter(ValueFromRemainingArguments)]$Rest)
  $ErrorActionPreference = 'Continue'
  $out = & $File @Rest 2>&1 | Out-String
  if ($LASTEXITCODE) { throw "$File $Rest`n$out" }
  $out
}

$hostExe = "$from\housecall-host.exe", "$from\host\target\release\housecall-host.exe" | Where-Object { Test-Path $_ } | Select-Object -First 1
$node = if (Test-Path "$from\node.exe") { "$from\node.exe" } else { (Get-Command node.exe -ErrorAction Ignore).Source }
if (-not $Remove) { # checked before anything that already works is stopped
  if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Build -lt 17763) { throw 'It needs 64-bit Windows 10 (1809) or newer.' }
  if (-not $hostExe) { throw 'housecall-host.exe is missing. Extract the whole zip first, or build it as the README says.' }
  if (-not $node) { throw 'node.exe is missing. Extract the whole zip first, or install Node 24.' }
  if (-not (Test-Path "$from\node_modules")) { throw 'node_modules is missing. Extract the whole zip first, or run "npm ci".' }
  $forSid = (New-Object Security.Principal.NTAccount($For)).Translate([Security.Principal.SecurityIdentifier]).Value
}

if (Get-ScheduledTask $task -ErrorAction Ignore) { Unregister-ScheduledTask $task -Confirm:$false }
foreach ($n in $names) { if (Get-Service $n -ErrorAction Ignore) { Stop-Service $n -Force; (Get-Service $n).WaitForStatus('Stopped', '00:00:20') } }
# versions before 1.0 kept the chat app in pm2
if ((Get-Command pm2 -ErrorAction Ignore) -and (Test-Path "$env:USERPROFILE\.pm2\dump.pm2") -and (Select-String -Quiet -SimpleMatch 'Housecall\\chats' "$env:USERPROFILE\.pm2\dump.pm2")) { $ErrorActionPreference = 'Continue'; pm2 delete housecall 2>&1 | Out-Null; pm2 save --force 2>&1 | Out-Null; $ErrorActionPreference = 'Stop' }
Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$to\*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction Ignore }
Get-NetFirewallRule -Group 'Housecall' -ErrorAction Ignore | Remove-NetFirewallRule
Start-Sleep -Milliseconds 700
if ($Remove) {
  # chats that would otherwise go on by themselves
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -like '*\Housecall\keeper\*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction Ignore }
  foreach ($n in $names) { if (Get-Service $n -ErrorAction Ignore) { Invoke-Tool sc.exe delete $n | Out-Null } }
  if (Test-Path $to) { Remove-Item -LiteralPath $to -Recurse -Force }
  "Housecall is off this PC. Its password is still in $data and your chats in %LOCALAPPDATA%\Housecall. Delete those folders if you don't want them."
  if (-not $Quiet) { Read-Host 'Press Enter to close' }
  return
}

New-Item -ItemType Directory -Force $to, "$to\web", "$to\chats", $data, "$data\private", "$data\logs" | Out-Null
Copy-Item $hostExe "$to\housecall-host.exe" -Force
Copy-Item $node "$to\node.exe" -Force
foreach ($d in "$to\web\public", "$to\web\node_modules", "$to\node_modules") { if (Test-Path $d) { Remove-Item -LiteralPath $d -Recurse -Force } }
Copy-Item "$from\public" "$to\web\public" -Recurse
Copy-Item "$from\node_modules" "$to\node_modules" -Recurse # shared by both halves
Copy-Item "$from\front.js", "$from\rtc.js", "$from\cert.js", "$from\lib.js", "$from\package.json" "$to\web" -Force
Copy-Item "$from\server.js", "$from\ai.js", "$from\mcp.js", "$from\keeper.js", "$from\push.js", "$from\apps.js", "$from\agents.js", "$from\settings.js", "$from\lib.js", "$from\claude-settings-schema.json", "$from\package.json" "$to\chats" -Force

Get-ChildItem $to -Recurse -File | Unblock-File

# New-Service takes the quoted path as it is, on every PowerShell. sc.exe then sets the account, which has no password.
if (-not (Get-Service HousecallWeb -ErrorAction Ignore)) { New-Service HousecallWeb -BinaryPathName "`"$to\housecall-host.exe`" web" -DisplayName 'Housecall web' -Description 'The Housecall page, its password and its link to phones.' -StartupType Automatic | Out-Null }
Invoke-Tool sc.exe config HousecallWeb obj= 'NT SERVICE\HousecallWeb' | Out-Null
$sid = [regex]::Match((Invoke-Tool sc.exe showsid HousecallWeb), 'S-1-5-80[-\d]+').Value # always the same for this service name
if (-not $sid) { throw 'Could not read the web service account.' }
if (-not (Get-Service HousecallScreen -ErrorAction Ignore)) { New-Service HousecallScreen -BinaryPathName "`"$to\housecall-host.exe`" screen $sid" -DisplayName 'Housecall screen' -Description 'Shows this PC''s screens in Housecall and takes input from it.' -StartupType Automatic | Out-Null }
foreach ($n in $names) { Invoke-Tool sc.exe failure $n reset= 3600 actions= restart/2000/restart/5000/restart/30000 | Out-Null }

# *S-1-5-18 is the system, *S-1-5-32-544 administrators
Invoke-Tool icacls.exe $data /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*${sid}:(OI)(CI)RX" "*${forSid}:(OI)(CI)RX" | Out-Null
Invoke-Tool icacls.exe $data /remove:g '*S-1-5-32-545' | Out-Null
Invoke-Tool icacls.exe "$data\logs" /grant:r "*${sid}:(OI)(CI)M" | Out-Null
Invoke-Tool icacls.exe "$data\private" /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*${sid}:(OI)(CI)M" | Out-Null
# the secret the two halves share. Whoever can read it can use the chats, so other people's accounts on this PC can't. New each time.
$bytes = New-Object byte[] 32; $rng = [Security.Cryptography.RandomNumberGenerator]::Create(); $rng.GetBytes($bytes); $rng.Dispose()
[IO.File]::WriteAllText("$data\link.txt", -join ($bytes | ForEach-Object { $_.ToString('x2') }))

# 100.64.0.0/10 is Tailscale. Housecall itself refuses it until it is turned on in Settings.
$home_ = '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'
New-NetFirewallRule -Group Housecall -DisplayName 'Housecall page' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8470 -Program "$to\node.exe" -RemoteAddress $home_ | Out-Null
New-NetFirewallRule -Group Housecall -DisplayName 'Housecall secure page' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 443 -Program "$to\node.exe" -RemoteAddress $home_ | Out-Null
New-NetFirewallRule -Group Housecall -DisplayName 'Housecall screen' -Direction Inbound -Action Allow -Protocol UDP -LocalPort 8480-8499 -Program "$to\node.exe" -RemoteAddress $home_ | Out-Null
foreach ($n in 'HousecallScreen', 'HousecallWeb') { Start-Service $n }

# The chat app runs as you, without administrator rights, so Claude has your files and your login. conhost keeps its window hidden.
# The second trigger looks every minute and starts it again if it ever stopped.
$run = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument "--headless `"$to\node.exe`" `"$to\chats\server.js`" --log"
$when = (New-ScheduledTaskTrigger -AtLogOn -User $For), (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1))
$how = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -Priority 5
Register-ScheduledTask $task -Action $run -Trigger $when -Settings $how -Principal (New-ScheduledTaskPrincipal -UserId $For -LogonType Interactive -RunLevel Limited) -Description 'Housecall: chats, files and settings.' | Out-Null
Start-ScheduledTask $task

$ready = $false
foreach ($i in 1..30) { try { $ready = (Invoke-RestMethod 'http://localhost:8470/api/me' -UseBasicParsing) -ne $null; break } catch { Start-Sleep 1 } }
if (-not $ready) { throw "It is installed, but the page doesn't answer. Look in $data\logs." }
$ip = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction Ignore | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1 | ForEach-Object { (Get-NetIPAddress -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4 -ErrorAction Ignore | Select-Object -First 1).IPAddress }
"`nHousecall is running."
"  1. On this PC, open http://localhost:8470 and choose a password."
if ($ip) { "  2. On your phone, on the same network, open http://${ip}:8470" }
if (-not (Test-Path "$env:USERPROFILE\.local\bin\claude.exe") -and -not (Get-Command claude.exe -ErrorAction Ignore)) { "  Claude Code isn't on this PC. You can use other models instead, or get it at https://claude.com/claude-code" }
if (-not $Quiet) { explorer.exe 'http://localhost:8470'; Read-Host "`nPress Enter to close" }
exit 0
