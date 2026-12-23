# Registers "A1 Backup Pull": tools/pull-backups.mjs once a day and at logon, so
# Backup/Index Backups/ (the copy in git, docs/TaskHub/backup-restore.md) stays
# current. Nothing ran it from 2026-10-19 to 2026-12-23.
#
# It never wakes the PC (rulebook: a morning job runs when the PC wakes): no
# WakeToRun, and StartWhenAvailable runs a missed day once the PC is on again.
# It runs hidden through wscript (no console window). The files it writes are
# committed and pushed by A1's auto-commit watcher like any other change.
#
# Needs the read-only pull secret in A1\.a1b-pull-secret (gitignored; see the
# header of tools/pull-backups.mjs). Without it the task is not registered.
#
# Run once per PC (A1-Priv tools/pc-setup.ps1 does):
#   powershell -ExecutionPolicy Bypass -File tools\pull-backups-task.ps1
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $repo '.a1b-pull-secret'))) {
  Write-Host 'No .a1b-pull-secret in A1: the backup pull is not set up on this PC.'
  return
}
$node = (Get-Command node -ErrorAction Stop).Source
$scripts = Join-Path $env:USERPROFILE 'Scripts'
New-Item -ItemType Directory -Force $scripts | Out-Null
$vbs = Join-Path $scripts 'A1-BackupPull.vbs'
$log = Join-Path $scripts 'A1-BackupPull.log'
$cmd = 'cmd.exe /c cd /d ""' + $repo + '"" && ""' + $node + '"" tools\pull-backups.mjs > ""' + $log + '"" 2>&1'
Set-Content -Path $vbs -Value ('CreateObject("Wscript.Shell").Run "' + $cmd + '", 0, False') -Encoding ASCII

$action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\wscript.exe') -Argument ('"' + $vbs + '"')
$triggers = @(
  (New-ScheduledTaskTrigger -Daily -At '10:00'),
  (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME)
)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopOnIdleEnd -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -MultipleInstances IgnoreNew
$settings.WakeToRun = $false
Register-ScheduledTask -TaskName 'A1 Backup Pull' -Action $action -Trigger $triggers -Settings $settings `
  -Description 'A1 tools/pull-backups.mjs: device backups into Backup/Index Backups (never wakes the PC).' -Force | Out-Null
Write-Host 'Registered "A1 Backup Pull" (daily 10:00 and at logon, only while the PC is on).'
