<#
.SYNOPSIS
  Tests and builds Tabitis: the Go helper and both extension targets.
  Needs Go (1.24+) and Node (20+) on PATH. Add -Install to also run installer\install.ps1.
#>
param([switch]$Install, [switch]$SkipTests)
$ErrorActionPreference = 'Stop'
$orig = Get-Location
try {
  Set-Location (Join-Path $PSScriptRoot 'helper')
  if (-not $SkipTests) { go test ./...; if ($LASTEXITCODE) { throw 'helper tests failed' } }
  go build -ldflags '-s -w' -o tabitis-helper.exe .; if ($LASTEXITCODE) { throw 'helper build failed' }
  Set-Location (Join-Path $PSScriptRoot 'extension')
  if (-not $SkipTests) { node --test test/; if ($LASTEXITCODE) { throw 'extension tests failed' } }
  node build.mjs; if ($LASTEXITCODE) { throw 'extension build failed' }
  if ($Install) { & (Join-Path $PSScriptRoot 'installer\install.ps1') }
} finally { Set-Location $orig }
