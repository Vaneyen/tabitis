<#
.SYNOPSIS
  End-to-end test of a Tabitis release zip, in a sandbox. Never touches the
  live install.

.DESCRIPTION
  Unzips the package to a temp folder, runs its installer with
  -Dest <temp>\data and -RegistryRoot HKCU:\Software\TabitisTest, checks
  everything the installer should produce, runs its uninstaller the same way,
  checks that's all gone, then deletes the sandbox. Before and after, it
  fingerprints the live install (%LOCALAPPDATA%\Tabitis files and the four
  real browser registry keys) and fails if anything changed.

  What it can't cover: a browser only uses the real registry keys, so loading
  the extension and connecting still needs a real install on a test machine.

.PARAMETER Zip
  The package to test. Default: the newest release\Tabitis-*.zip.
#>
param([string]$Zip)
$ErrorActionPreference = 'Stop'
$HostName = 'tabitis.helper'
$TestRoot = 'HKCU:\Software\TabitisTest'
$LiveDest = Join-Path $env:LOCALAPPDATA 'Tabitis'
$BrowserKeys = @(
  'Google\Chrome\NativeMessagingHosts',
  'Microsoft\Edge\NativeMessagingHosts',
  'BraveSoftware\Brave-Browser\NativeMessagingHosts',
  'Mozilla\NativeMessagingHosts')

if (-not $Zip) {
  $Zip = Get-ChildItem (Join-Path $PSScriptRoot 'release\Tabitis-*.zip') -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $Zip -or -not (Test-Path $Zip)) { throw 'No package found. Run package.ps1 first, or pass -Zip.' }

$failures = New-Object System.Collections.Generic.List[string]
function Check([bool]$ok, [string]$what) {
  if ($ok) { Write-Host "  PASS  $what" } else { Write-Host "  FAIL  $what" -ForegroundColor Red; $failures.Add($what) }
}
# Start a packaged script the way Install.cmd / Uninstall.cmd do: a fresh
# Windows PowerShell with -File (not "&", which hides -File-only bugs).
function RunLikeCmd([string]$script, [string]$label) {
  $ErrorActionPreference = 'Continue'  # the child's errors are a FAIL to report, not a crash
  $out =& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Dest $dest -RegistryRoot $TestRoot 2>&1
  $code = $LASTEXITCODE
  $out | Out-Host
  Check ($code -eq 0) "$label exits cleanly (powershell -File, as the .cmd runs it)"
}
function Sha256([string]$path) {
  $sha = [Security.Cryptography.SHA256]::Create(); $fs = [IO.File]::OpenRead($path)
  try { -join ($sha.ComputeHash($fs) | ForEach-Object { $_.ToString('x2') }) } finally { $fs.Dispose(); $sha.Dispose() }
}

# Fingerprint of the live install: helper files (not the database, which the
# browsers may be writing to right now) and the real registry values.
function LiveFingerprint {
  $lines = @()
  foreach ($f in @('tabitis-helper.exe', "$HostName.chromium.json", "$HostName.firefox.json")) {
    $p = Join-Path $LiveDest $f
    $lines += if (Test-Path $p) { "$f $(Sha256 $p)" } else { "$f missing" }
  }
  $ext = Join-Path $LiveDest 'extension'
  $lines += if (Test-Path $ext) { "extension " + ((Get-ChildItem -Recurse -File $ext | Sort-Object FullName | ForEach-Object { Sha256 $_.FullName }) -join ',') } else { 'extension missing' }
  foreach ($k in $BrowserKeys) {
    $p = Join-Path (Join-Path 'HKCU:\Software' $k) $HostName
    $lines += if (Test-Path $p) { "$k = $((Get-Item $p).GetValue(''))" } else { "$k missing" }
  }
  $lines -join "`n"
}

$sandbox = Join-Path $env:TEMP ("tabitis sandbox-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
$dest = Join-Path $sandbox 'data'
# Belt and braces: the sandbox must never be the live install.
if ($dest -eq $LiveDest -or $TestRoot -eq 'HKCU:\Software') { throw 'Sandbox paths point at the live install. Refusing.' }
if (Test-Path $TestRoot) { Remove-Item -Recurse -Force $TestRoot }

Write-Host "Package: $Zip"
Write-Host "Sandbox: $sandbox  +  $TestRoot"
$before = LiveFingerprint
try {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($Zip, $sandbox)
  $pkg = Get-ChildItem -Directory $sandbox | Where-Object Name -like 'Tabitis-*' | Select-Object -First 1 -ExpandProperty FullName

  Write-Host "`nPackage layout"
  foreach ($f in @('Install.cmd', 'Uninstall.cmd', 'INSTALL.md', 'LICENSE', 'VERSION.txt', 'installer\install.ps1', 'installer\uninstall.ps1',
                   'helper\tabitis-helper.exe', 'extension\dist\extension-ids.json', 'extension\dist\chromium\manifest.json', 'extension\dist\firefox\manifest.json')) {
    Check (Test-Path (Join-Path $pkg $f)) $f
  }
  Check ((Get-Content (Join-Path $pkg 'Install.cmd') -Raw) -match 'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0installer\\install\.ps1"') 'Install.cmd starts install.ps1 with -File'
  $private = Get-ChildItem -Recurse -File $pkg | Where-Object { $_.Name -match '\.(db|db-wal|db-shm|pem)$' }
  Check (-not $private) 'no database or key files'

  Write-Host "`nInstall (sandbox)"
  RunLikeCmd (Join-Path $pkg 'installer\install.ps1') 'install'
  $exe = Join-Path $dest 'tabitis-helper.exe'
  Check (Test-Path $exe) 'helper copied'
  Check ((Sha256 $exe) -eq (Sha256 (Join-Path $pkg 'helper\tabitis-helper.exe'))) 'helper matches the package'
  $null = & $exe --selftest 2>&1
  Check ($LASTEXITCODE -eq 0) 'installed helper selftest'

  $ids = Get-Content -Raw (Join-Path $pkg 'extension\dist\extension-ids.json') | ConvertFrom-Json
  foreach ($t in @('chromium', 'firefox')) {
    $mf = Join-Path $dest "$HostName.$t.json"
    Check (Test-Path $mf) "$t manifest written"
    if (-not (Test-Path $mf)) { continue }
    $bytes = [IO.File]::ReadAllBytes($mf)
    Check (-not ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)) "$t manifest has no BOM"
    $m = Get-Content -Raw $mf | ConvertFrom-Json
    Check ($m.name -eq $HostName -and $m.type -eq 'stdio') "$t manifest name and type"
    Check ($m.path -eq $exe) "$t manifest points at the installed helper"
    if ($t -eq 'chromium') { Check ($m.allowed_origins -contains "chrome-extension://$($ids.chromium[0])/") 'chromium manifest allows the pinned extension ID' }
    else { Check ($m.allowed_extensions -contains $ids.firefox[0]) 'firefox manifest allows the add-on ID' }
  }
  foreach ($k in $BrowserKeys) {
    $p = Join-Path (Join-Path $TestRoot $k) $HostName
    $want = if ($k -like 'Mozilla*') { "$HostName.firefox.json" } else { "$HostName.chromium.json" }
    Check ((Test-Path $p) -and (Get-Item $p).GetValue('') -eq (Join-Path $dest $want)) "registry: $k"
  }
  foreach ($t in @('chromium', 'firefox')) {
    Check (Test-Path (Join-Path $dest "extension\$t\manifest.json")) "extension copied: $t"
  }

  Write-Host "`nReinstall over itself (the update path)"
  RunLikeCmd (Join-Path $pkg 'installer\install.ps1') 'reinstall' *> $null
  Check ((Test-Path $exe) -and (Test-Path (Join-Path $dest 'extension\chromium\manifest.json'))) 'second install succeeds'

  Write-Host "`nUninstall (sandbox)"
  RunLikeCmd (Join-Path $pkg 'installer\uninstall.ps1') 'uninstall'
  Check (-not (Test-Path $exe)) 'helper removed'
  Check (-not (Test-Path (Join-Path $dest 'extension'))) 'extension folder removed'
  Check (-not (Get-ChildItem $dest -Filter "$HostName.*.json" -ErrorAction SilentlyContinue)) 'manifests removed'
  foreach ($k in $BrowserKeys) { Check (-not (Test-Path (Join-Path (Join-Path $TestRoot $k) $HostName))) "registry removed: $k" }
}
finally {
  if (Test-Path $TestRoot) { Remove-Item -Recurse -Force $TestRoot }
  if (Test-Path $sandbox) { Remove-Item -Recurse -Force $sandbox -ErrorAction SilentlyContinue }
  Write-Host "`nLive install"
  Check ((LiveFingerprint) -eq $before) 'live install unchanged (helper, manifests, extension, real registry keys)'
  Check (-not (Test-Path $TestRoot)) 'test registry key cleaned up'
}

Write-Host ''
if ($failures.Count) { Write-Host "$($failures.Count) check(s) failed." -ForegroundColor Red; exit 1 }
Write-Host 'All checks passed.' -ForegroundColor Green
