<#
.SYNOPSIS
  Builds a developer package: everything needed to carry on developing Tabitis
  on another Windows machine.

.DESCRIPTION
  release\Tabitis-dev-<date>.zip holds:
    Setup.cmd, dev-setup.ps1, DEV-SETUP.md
    tabitis.bundle    the git repo with full history (committed work only)
    dev-identity.txt  this repo's commit author
    .keys\            the private key behind the pinned Chromium extension ID
    release\xpi\      signed Firefox add-ons (a signed version can't be re-signed)
    go-modules\       the helper's Go libraries as an offline module proxy
                      (Setup.cmd -OfflineGo builds without internet access)
    diagnose-network.ps1, HANDOFF-CLAUDE.md  for troubleshooting on the target
  It contains a private key: keep it to your own machines, don't share it.
  No database or AMO credentials go in.
#>
param([switch]$NoGoModules)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

if (git -C $root status --porcelain) { throw 'Uncommitted changes: commit them first (the bundle only carries commits).' }

$name = "Tabitis-dev-$(Get-Date -Format 'yyyy-MM-dd')"
$release = Join-Path $root 'release'
$stage = Join-Path $release $name
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

git -C $root bundle create (Join-Path $stage 'tabitis.bundle') --all
if ($LASTEXITCODE) { throw 'git bundle failed' }
git -C $root bundle verify (Join-Path $stage 'tabitis.bundle') | Out-Null
if ($LASTEXITCODE) { throw 'git bundle verify failed' }

Copy-Item (Join-Path $root 'dev\dev-setup.ps1') $stage
Copy-Item (Join-Path $root 'dev\DEV-SETUP.md') $stage
Copy-Item (Join-Path $root 'dev\diagnose-network.ps1') $stage
Copy-Item (Join-Path $root 'dev\HANDOFF-CLAUDE.md') $stage

if (-not $NoGoModules) {
  # The download cache is laid out exactly like a module proxy, so copying the
  # helper's modules from it gives a proxy that works from a folder.
  Push-Location (Join-Path $root 'helper')
  try { $json = (go mod download -json | Out-String) } finally { Pop-Location }
  if ($LASTEXITCODE) { throw 'go mod download failed' }
  $cacheRoot = Join-Path (go env GOMODCACHE) 'cache\download'
  $mods = $json -replace '}\s*{', '}|||{' -split '\|\|\|' | ForEach-Object { $_ | ConvertFrom-Json }
  foreach ($m in $mods) {
    foreach ($f in @($m.Info, $m.GoMod, $m.Zip)) {
      if (-not $f) { continue }
      $rel = $f.Substring($cacheRoot.Length).TrimStart('\')
      $dst = Join-Path $stage "go-modules\$rel"
      New-Item -ItemType Directory -Force -Path (Split-Path $dst) | Out-Null
      Copy-Item $f $dst
    }
  }
  Write-Host "Go modules for offline builds: $($mods.Count)"
}
"@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0dev-setup.ps1`" %*`r`nset rc=%errorlevel%`r`npause`r`nexit /b %rc%" |
  Set-Content -Encoding ascii (Join-Path $stage 'Setup.cmd')
"name=$(git -C $root config user.name)`r`nemail=$(git -C $root config user.email)" |
  Set-Content -Encoding ascii (Join-Path $stage 'dev-identity.txt')
foreach ($d in @('.keys', 'release\xpi')) {
  $src = Join-Path $root $d
  if (Test-Path $src) { Copy-Item -Recurse $src (Join-Path $stage $d) }
}

$bad = Get-ChildItem -Recurse -File $stage | Where-Object { $_.Name -match '\.(db|db-wal|db-shm)$' -or $_.Name -eq 'amo-credentials.txt' }
if ($bad) { throw "Refusing to package: $($bad.FullName -join ', ')" }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = Join-Path $release "$name.zip"
if (Test-Path $zip) { Remove-Item -Force $zip }
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [IO.Compression.CompressionLevel]::Optimal, $true)
Write-Host "Developer package: $zip"
Write-Host "Commits: $(git -C $root rev-list --count HEAD), head $(git -C $root log --oneline -1)"
