# Installs the packaged zip on a clean Windows, signs in, updates over it, and takes it off again. Never run it on a PC that uses Housecall.
param([string]$Folder)
$ErrorActionPreference = 'Stop'
function Check($what, $ok) { if (-not $ok) { throw "FAILED: $what" }; "ok: $what" }
function Install { powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$Folder\install.ps1" -Quiet @args; if ($LASTEXITCODE) { throw "install.ps1 ended with $LASTEXITCODE" } }
$base = 'http://localhost:8470'; $post = @{ Method = 'Post'; ContentType = 'application/json'; Headers = @{ Origin = $base } }
function Wait-Chats($session) { foreach ($i in 1..90) { try { return Invoke-RestMethod "$base/api/commands" -WebSession $session } catch { Start-Sleep 1 } }; throw 'FAILED: the chat app never answered' }
try {
  Install
  Check 'both services run' ((Get-Service HousecallWeb, HousecallScreen | Where-Object Status -eq Running).Count -eq 2)
  Check 'the web service has its own account' ((Get-CimInstance Win32_Service -Filter "Name='HousecallWeb'").StartName -eq 'NT SERVICE\HousecallWeb')
  Check 'it asks for a first password' (Invoke-RestMethod "$base/api/me").canSetUp
  $null = Invoke-RestMethod "$base/api/setup" @post -Body '{"password":"only for this test"}' -SessionVariable s
  Check 'signed in' (Invoke-RestMethod "$base/api/me" -WebSession $s).signedIn
  Check 'chats answer' (Wait-Chats $s).home
  Check 'files list' (Invoke-RestMethod "$base/api/folder?path=C:\" -WebSession $s).items.Count
  Check 'settings read' (Invoke-RestMethod "$base/api/settings" -WebSession $s).settings.Count
  $acl = (Get-Acl "$env:ProgramData\Housecall\link.txt").Access.IdentityReference.Value
  Check 'other accounts cannot read the shared secret' (-not ($acl -match 'Users$|Everyone'))
  Get-Process node | Where-Object Path -like '*Housecall*' | Stop-Process -Force; Start-Sleep 3
  Check 'both halves come back after a crash' (Wait-Chats $s).home
  Install
  Check 'an update keeps the sign-in' (Invoke-RestMethod "$base/api/me" -WebSession $s).signedIn
  Check 'chats answer after the update' (Wait-Chats $s).home
  Install -Remove
  Check 'services are gone' (-not (Get-Service Housecall* -ErrorAction Ignore))
  Check 'the task is gone' (-not (Get-ScheduledTask 'Housecall chats' -ErrorAction Ignore))
  Check 'the program is gone' (-not (Test-Path "$env:ProgramFiles\Housecall"))
  'ALL GOOD'
} catch {
  $_ | Out-String
  Get-ScheduledTaskInfo 'Housecall chats' -ErrorAction Ignore | Format-List | Out-String
  Get-Content "$env:ProgramData\Housecall\logs\*", "$env:LOCALAPPDATA\Housecall\chats.log" -ErrorAction Ignore
  exit 1
}
