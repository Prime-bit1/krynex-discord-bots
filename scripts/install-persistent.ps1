#requires -version 5.1
<#
  Installs KRYNEX Discord bots as a persistent hidden Windows Scheduled Task.

  - runs at logon of the current user
  - repeats every 5 minutes as a watchdog (MultipleInstances = IgnoreNew)
  - Task Scheduler restarts it on failure after 1 minute, forever
  - execution time limit is disabled (runs 24/7)
  - hidden window, logs to data\logs\bots.log (rotated at 5 MB)
  - the Node runner restarts any crashed bot child with fast backoff

  Usage (normal PowerShell, no admin required for the current user):
      powershell -ExecutionPolicy Bypass -File scripts\install-persistent.ps1
  Remove:
      powershell -ExecutionPolicy Bypass -File scripts\install-persistent.ps1 -Remove
#>
param(
  [switch]$Remove,
  [string]$TaskName = 'KRYNEX-DiscordBots'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $node) {
  foreach ($candidate in @('C:\Program Files\nodejs\node.exe', 'C:\Program Files (x86)\nodejs\node.exe')) {
    if (Test-Path $candidate) { $node = $candidate; break }
  }
}
if (-not $node -and -not $Remove) { throw 'node.exe not found. Install Node.js 18+ first.' }

if ($Remove) {
  try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch { }
  try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch { }
  Write-Host "Removed scheduled task $TaskName."
  exit 0
}

$entry = Join-Path $root 'scripts\start-all.mjs'
if (-not (Test-Path $entry)) { throw "Runner not found: $entry" }

# Ensure the log folder exists so Task Scheduler never starts into a missing path.
New-Item -ItemType Directory -Force -Path (Join-Path $root 'data\logs') | Out-Null

$user = if ($env:USERDOMAIN) { "$env:USERDOMAIN\$env:USERNAME" } else { $env:USERNAME }

$action = New-ScheduledTaskAction -Execute $node -Argument "`"scripts\start-all.mjs`"" -WorkingDirectory $root

$triggers = @(
  (New-ScheduledTaskTrigger -AtLogOn -User $user),
  # Extra watchdog: if the runner was killed manually while the user stays logged in,
  # this trigger restarts it within 5 minutes. MultipleInstances=IgnoreNew prevents doubles.
  (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5))
)

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew `
  -StartWhenAvailable `
  -Hidden

$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

$desc = 'KRYNEX Discord bots (Setup + Update Feed + Roblox Watch) 24/7 runner. Restarts crashed bots and itself.'

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Description $desc -Force | Out-Null
Write-Host "Registered scheduled task '$TaskName' for $user."
Write-Host "Runner: $node $entry"
Write-Host "Log:    $(Join-Path $root 'data\logs\bots.log')"

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  if ((Get-ScheduledTask -TaskName $TaskName).State -eq 'Running') { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1 }
  Start-ScheduledTask -TaskName $TaskName
  Write-Host "Started '$TaskName' in the background."
}
