<#
.SYNOPSIS
  Removes the Tabitis helper registration for the current user.
.PARAMETER RemoveData
  Also delete the database and backups in %LOCALAPPDATA%\Tabitis. Without
  this switch your history is kept.
.PARAMETER Dest
  Install folder. Default: %LOCALAPPDATA%\Tabitis. Testing only.
.PARAMETER RegistryRoot
  Where the browser keys live. Default: HKCU:\Software. Testing only.
#>
[CmdletBinding()]
param(
  [switch]$RemoveData,
  [string]$Dest = (Join-Path $env:LOCALAPPDATA 'Tabitis'),
  [string]$RegistryRoot = 'HKCU:\Software'
)
$ErrorActionPreference = 'Stop'
$HostName = 'tabitis.helper'

foreach ($k in @(
  'Google\Chrome\NativeMessagingHosts',
  'Microsoft\Edge\NativeMessagingHosts',
  'BraveSoftware\Brave-Browser\NativeMessagingHosts',
  'Mozilla\NativeMessagingHosts')) {
  $p = Join-Path (Join-Path $RegistryRoot $k) $HostName
  if (Test-Path $p) { Remove-Item -Force $p; Write-Host "Removed $p" }
}
foreach ($f in @('tabitis-helper.exe', "$HostName.chromium.json", "$HostName.firefox.json")) {
  $p = Join-Path $Dest $f
  if (Test-Path $p) { Remove-Item -Force $p }
}
$ext = Join-Path $Dest 'extension'
if (Test-Path $ext) { Remove-Item -Recurse -Force $ext }
if ($RemoveData) {
  $answer = Read-Host "Delete ALL Tabitis data in $Dest (database and backups)? Type DELETE to confirm"
  if ($answer -eq 'DELETE') { Remove-Item -Recurse -Force $Dest; Write-Host 'Data deleted.' }
  else { Write-Host 'Data kept.' }
} else {
  Write-Host "Helper removed. Your data is still in $Dest."
}
Write-Host 'Remove the extension from each browser yourself (Extensions page > Remove).'
