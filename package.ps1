<#
.SYNOPSIS
  Builds a self-contained Tabitis zip for installing on other Windows machines.
  The target machine needs no Go, Node or admin rights.

.DESCRIPTION
  Runs build.ps1 (tests + build), then stages:
    Install.cmd, Uninstall.cmd, INSTALL.md, LICENSE, VERSION.txt
    installer\  helper\tabitis-helper.exe  extension\dist\
  and zips it to release\Tabitis-<version>-win-x64.zip with a .sha256 file.
  No database, keys or personal data go in the zip.
#>
param([switch]$SkipTests)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

& (Join-Path $root 'build.ps1') -SkipTests:$SkipTests

$version = (Get-Content -Raw (Join-Path $root 'extension\src\desktop\manifest.platform.json') | ConvertFrom-Json).version
# Helper and extension version independently (docs/06 D50). The bundled helper
# must be at least the minimum this extension asks for.
$helperV = (& (Join-Path $root 'helper\tabitis-helper.exe') --version | Out-String).Trim()
$nativeJs = Get-Content -Raw (Join-Path $root 'extension\src\desktop\lib\native.js')
if ($nativeJs -notmatch 'MIN_HELPER_VERSION = "([0-9.]+)"') { throw 'MIN_HELPER_VERSION not found in extension\src\desktop\lib\native.js' }
$minHelper = $Matches[1]
if ([version]$helperV -lt [version]$minHelper) { throw "Bundled helper is $helperV but extension $version needs helper $minHelper or newer. Bump helperVersion in helper\handlers.go." }
Write-Host "Extension $version, helper $helperV (extension needs helper $minHelper or newer)"
$name = "Tabitis-$version-win-x64"
$release = Join-Path $root 'release'
$stage = Join-Path $release $name
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force -Path $stage, "$stage\helper", "$stage\extension" | Out-Null

Copy-Item -Recurse (Join-Path $root 'installer') "$stage\installer"
Copy-Item (Join-Path $root 'helper\tabitis-helper.exe') "$stage\helper\"
Copy-Item -Recurse (Join-Path $root 'extension\dist') "$stage\extension\dist"
Copy-Item (Join-Path $root 'LICENSE') $stage
Copy-Item (Join-Path $root 'installer\INSTALL.md') $stage

# Signed Firefox add-on for this version, if sign-firefox.ps1 has made one.
$xpi = Get-ChildItem (Join-Path $root 'release\xpi') -Filter "*$version*.xpi" -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($xpi) { Copy-Item $xpi.FullName (Join-Path $stage "Tabitis-$version-firefox.xpi"); Write-Host "Included signed Firefox add-on: $($xpi.Name)" }
else { Write-Warning "No signed Firefox add-on for $version in release\xpi. Run sign-firefox.ps1, then package again (Firefox users would need Load Temporary Add-on)." }

$commit = (git -C $root rev-parse --short HEAD 2>$null)
$dirty = if (git -C $root status --porcelain 2>$null) { ' (uncommitted changes)' } else { '' }
"Tabitis $version`r`nBuilt $(Get-Date -Format 'yyyy-MM-dd HH:mm') from commit $commit$dirty" | Set-Content -Encoding ascii "$stage\VERSION.txt"

"@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0installer\install.ps1`"`r`nset rc=%errorlevel%`r`npause`r`nexit /b %rc%" |
  Set-Content -Encoding ascii "$stage\Install.cmd"
"@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0installer\uninstall.ps1`" %*`r`nset rc=%errorlevel%`r`npause`r`nexit /b %rc%" |
  Set-Content -Encoding ascii "$stage\Uninstall.cmd"

# Safety net: nothing private in the package.
$bad = Get-ChildItem -Recurse -File $stage | Where-Object { $_.Name -match '\.(db|db-wal|db-shm|pem)$' -or $_.FullName -match '\\\.keys\\' }
if ($bad) { throw "Refusing to package private files: $($bad.FullName -join ', ')" }

$zip = Join-Path $release "$name.zip"
if (Test-Path $zip) { Remove-Item -Force $zip }
Compress-Archive -Path $stage -DestinationPath $zip
# .NET directly: Get-FileHash is missing on some Windows PowerShell 5.1 installs.
$sha = [Security.Cryptography.SHA256]::Create()
$fs = [IO.File]::OpenRead($zip)
try { $hash = -join ($sha.ComputeHash($fs) | ForEach-Object { $_.ToString('x2') }) } finally { $fs.Dispose(); $sha.Dispose() }
"$hash  $name.zip" | Set-Content -Encoding ascii "$zip.sha256"

Write-Host ''
Write-Host "Package: $zip"
Write-Host "SHA256:  $hash"
