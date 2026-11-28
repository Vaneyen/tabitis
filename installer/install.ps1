<#
.SYNOPSIS
  Installs the Tabitis helper for the current Windows user (no admin needed).

.DESCRIPTION
  Copies tabitis-helper.exe to %LOCALAPPDATA%\Tabitis, writes the
  native-messaging manifests, and registers them under HKCU for Chrome, Edge,
  Brave and Firefox. Run it again after rebuilding the helper or adding an
  extension ID. Your database is never touched.

.PARAMETER HelperPath
  The built helper. Default: ..\helper\tabitis-helper.exe

.PARAMETER ExtraChromiumIds
  Extra Chromium extension IDs to allow (e.g. a Chrome Web Store or Edge
  Add-ons ID). The pinned dev ID from extension\dist\extension-ids.json is
  always included.

.PARAMETER Dest
  Install folder. Default: %LOCALAPPDATA%\Tabitis. Testing only (test-package.ps1):
  a browser won't use a helper installed anywhere else.

.PARAMETER RegistryRoot
  Where the browser keys are written. Default: HKCU:\Software (the real
  browser keys). Testing only: e.g. HKCU:\Software\TabitisTest.
#>
[CmdletBinding()]
param(
  [string]$HelperPath = '',
  [string[]]$ExtraChromiumIds = @(),
  [string]$Dest = (Join-Path $env:LOCALAPPDATA 'Tabitis'),
  [string]$RegistryRoot = 'HKCU:\Software'
)
$ErrorActionPreference = 'Stop'
$HostName = 'tabitis.helper'
# Resolved here, not in param(): Windows PowerShell 5.1 leaves $PSScriptRoot
# empty in param defaults when started with -File (as Install.cmd does).
$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
if (-not $HelperPath) { $HelperPath = Join-Path $ScriptDir '..\helper\tabitis-helper.exe' }

if (-not (Test-Path $HelperPath)) { throw "Helper not found at $HelperPath. Build it first: cd helper; go build -ldflags '-s -w' -o tabitis-helper.exe ." }
New-Item -ItemType Directory -Force -Path $Dest | Out-Null

# Files from a downloaded zip carry the "from the internet" mark; clear it so
# the helper and scripts run. Harmless when the mark isn't there.
foreach ($d in @($ScriptDir, (Split-Path $HelperPath), (Join-Path $ScriptDir '..\extension\dist'))) {
  if ((Get-Command Unblock-File -ErrorAction SilentlyContinue) -and (Test-Path $d)) { Get-ChildItem -Recurse -File $d -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue }
}

# Copying over a running helper fails; browsers start it on demand, so ask the user to retry.
$ExePath = Join-Path $Dest 'tabitis-helper.exe'
try { Copy-Item -Force $HelperPath $ExePath }
catch { throw "Couldn't replace $ExePath (a browser is probably using it). Close your browsers, or wait a minute, and run this again." }

$selftest = & $ExePath --selftest 2>&1
if ($LASTEXITCODE -ne 0) { throw "Helper selftest failed: $selftest" }
Write-Host "Helper selftest: $selftest"

$idsFile = Join-Path $ScriptDir '..\extension\dist\extension-ids.json'
$chromiumIds = @()
$firefoxIds = @('tabitis@tabitis')
if (Test-Path $idsFile) {
  $ids = Get-Content -Raw $idsFile | ConvertFrom-Json
  $chromiumIds += $ids.chromium
  if ($ids.firefox) { $firefoxIds = @($ids.firefox) }
}
$chromiumIds += $ExtraChromiumIds
$chromiumIds = $chromiumIds | Where-Object { $_ } | Select-Object -Unique
if (-not $chromiumIds) { Write-Warning 'No Chromium extension ID known. Build the extension first (node extension\build.mjs) or pass -ExtraChromiumIds.' }

$chromiumManifest = [ordered]@{
  name = $HostName
  description = 'Tabitis helper'
  path = $ExePath
  type = 'stdio'
  allowed_origins = @($chromiumIds | ForEach-Object { "chrome-extension://$_/" })
}
$firefoxManifest = [ordered]@{
  name = $HostName
  description = 'Tabitis helper'
  path = $ExePath
  type = 'stdio'
  allowed_extensions = @($firefoxIds)
}
$chromiumJson = Join-Path $Dest "$HostName.chromium.json"
$firefoxJson = Join-Path $Dest "$HostName.firefox.json"
# UTF-8 without BOM: browsers reject a BOM in these manifests.
$utf8 = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText($chromiumJson, ($chromiumManifest | ConvertTo-Json -Depth 4), $utf8)
[IO.File]::WriteAllText($firefoxJson, ($firefoxManifest | ConvertTo-Json -Depth 4), $utf8)

$keys = [ordered]@{
  'Google\Chrome\NativeMessagingHosts'               = $chromiumJson
  'Microsoft\Edge\NativeMessagingHosts'              = $chromiumJson
  'BraveSoftware\Brave-Browser\NativeMessagingHosts' = $chromiumJson
  'Mozilla\NativeMessagingHosts'                      = $firefoxJson
}
foreach ($k in $keys.Keys) {
  $path = Join-Path (Join-Path $RegistryRoot $k) $HostName
  New-Item -Force -Path $path | Out-Null
  Set-ItemProperty -Path $path -Name '(default)' -Value $keys[$k]
  Write-Host "Registered $path"
}

# Copy the built extension to a fixed folder, so "Load unpacked" keeps working
# after the download or repo folder moves. Reloading the extension picks up a new version.
$distDir = Join-Path $ScriptDir '..\extension\dist'
$extDest = Join-Path $Dest 'extension'
if (Test-Path (Join-Path $distDir 'chromium\manifest.json')) {
  foreach ($t in @('chromium', 'firefox')) {
    $src = Join-Path $distDir $t
    $dst = Join-Path $extDest $t
    if (Test-Path $src) {
      if (Test-Path $dst) { Remove-Item -Recurse -Force $dst }
      New-Item -ItemType Directory -Force -Path $dst | Out-Null
      Copy-Item -Recurse -Force (Join-Path $src '*') $dst
    }
  }
}

Write-Host ''
Write-Host "Installed to $Dest"
Write-Host "Allowed Chromium IDs: $($chromiumIds -join ', ')"
if (Test-Path $extDest) {
  Write-Host ''
  Write-Host 'Load the extension in each browser (Extensions page > Developer mode > Load unpacked):'
  Write-Host "  Chrome / Edge / Brave: $(Join-Path $extDest 'chromium')"
  Write-Host "  Firefox (about:debugging > Load Temporary Add-on): $(Join-Path $extDest 'firefox\manifest.json')"
  Write-Host 'Already loaded? Click Reload on the extension instead.'
} else {
  Write-Host 'Next: load the extension (see README), then restart each browser.'
}
