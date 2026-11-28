<#
.SYNOPSIS
  Sets up a Tabitis development machine from a developer package: checks for
  Git, Go and Node, installs any that are missing (per user, no admin),
  restores the repo with its full history, then builds and tests everything.

.DESCRIPTION
  Run it from an unzipped developer package (Setup.cmd does this). The
  package holds tabitis.bundle (the git repo), and optionally .keys\,
  release\xpi\ and dev-identity.txt.

  Missing tools are downloaded from their official sites (go.dev, nodejs.org,
  github.com/git-for-windows), checked against the published SHA256, and
  unzipped into %LOCALAPPDATA%\Programs\tabitis-dev-tools. Their folders are
  added to your user PATH. Nothing needs admin rights.

.PARAMETER Target
  Where to put the repo. Default: %USERPROFILE%\Projects\tabitis

.PARAMETER ToolsDir
  Where missing tools are unzipped. Default: %LOCALAPPDATA%\Programs\tabitis-dev-tools

.PARAMETER ForceInstallTools
  Install Go, Node and Git into ToolsDir even if they're already on PATH
  (for testing the installer).

.PARAMETER NoPathChange
  Don't touch the user PATH (tools are still used for this run).

.PARAMETER InstallHelper
  After building, run installer\install.ps1 so the browsers use this build.

.PARAMETER OfflineGo
  Build the helper from the package's go-modules folder instead of
  downloading Go libraries (for a machine whose internet access or DNS is
  broken). Only for this run; normal development needs Go online.

.PARAMETER CredentialsFile
  The Firefox signing key file. Default: %USERPROFILE%\.tabitis\amo-credentials.txt

.PARAMETER CheckCredentialsOnly
  Only check the signing key file and say what to do (e.g. after copying it
  in): Setup.cmd -CheckCredentialsOnly
#>
[CmdletBinding()]   # unknown options are an error, not silently ignored
param(
  [string]$Target = '',
  [string]$ToolsDir = '',
  [switch]$ForceInstallTools,
  [switch]$NoPathChange,
  [switch]$InstallHelper,
  [switch]$OfflineGo,
  [string]$CredentialsFile = '',
  [switch]$CheckCredentialsOnly
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is very slow with the progress bar on
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# Resolved here, not in param(): PowerShell 5.1 leaves $PSScriptRoot empty in param defaults under -File.
$Pkg = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
# Everything this run prints also goes to setup-log.txt next to Setup.cmd,
# so a closed window can't lose an error.
$log = Join-Path $Pkg 'setup-log.txt'
try { Start-Transcript -Path $log -Force | Out-Null } catch { $log = $null }
trap { if ($log) { Write-Host "`nERROR: $_" -ForegroundColor Red; Write-Host "Full log: $log"; Stop-Transcript | Out-Null }; break }
if (-not $Target) { $Target = Join-Path $env:USERPROFILE 'Projects\tabitis' }
if (-not $ToolsDir) { $ToolsDir = Join-Path $env:LOCALAPPDATA 'Programs\tabitis-dev-tools' }
if (-not $CredentialsFile) { $CredentialsFile = Join-Path $env:USERPROFILE '.tabitis\amo-credentials.txt' }

$MinGo = [version]'1.24'
$MinNode = [version]'20.0'
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'amd64' }
$nodeArch = if ($arch -eq 'arm64') { 'arm64' } else { 'x64' }

function Step([string]$m) { Write-Host "`n== $m" -ForegroundColor Cyan }
function Sha256([string]$path) {
  $sha = [Security.Cryptography.SHA256]::Create(); $fs = [IO.File]::OpenRead($path)
  try { -join ($sha.ComputeHash($fs) | ForEach-Object { $_.ToString('x2') }) } finally { $fs.Dispose(); $sha.Dispose() }
}
function Download([string]$url, [string]$expectedSha) {
  $file = Join-Path $env:TEMP ([IO.Path]::GetFileName(([uri]$url).AbsolutePath))
  Write-Host "  downloading $url"
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file
  if ($expectedSha) {
    $got = Sha256 $file
    if ($got -ne $expectedSha.ToLower()) { Remove-Item -Force $file; throw "SHA256 mismatch for $url (expected $expectedSha, got $got)" }
    Write-Host '  SHA256 verified'
  } else { Write-Host '  (no published SHA256 to check against; downloaded over HTTPS)' }
  $file
}
function Unzip([string]$zip, [string]$dest) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, $dest)
  Remove-Item -Force $zip
}
function UseDir([string]$dir) {
  if (($env:Path -split ';') -notcontains $dir) { $env:Path = "$dir;$env:Path" }
  if ($NoPathChange) { return }
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not $user) { $user = '' }
  if (($user -split ';') -notcontains $dir) {
    [Environment]::SetEnvironmentVariable('Path', (($dir, $user) -join ';').TrimEnd(';'), 'User')
    Write-Host "  added to your user PATH: $dir"
  }
}
function ToolVersion([string]$cmd, [scriptblock]$parse) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { return $null }
  try { & $parse } catch { $null }
}

# ---------------------------------------------------------------- signing key
# The Firefox signing key never travels in a package. Check its shape only;
# never print the values.
function CredentialState {
  if (-not (Test-Path $CredentialsFile)) { return 'missing' }
  $c = @{}
  foreach ($line in Get-Content $CredentialsFile) {
    if ($line -match '^\s*(AMO_JWT_ISSUER|AMO_JWT_SECRET)\s*=\s*(.*?)\s*$') { $c[$Matches[1]] = $Matches[2] }
  }
  if ($c['AMO_JWT_ISSUER'] -match '^user:\d+:\d+$' -and $c['AMO_JWT_SECRET'] -and $c['AMO_JWT_SECRET'].Length -ge 32) { return 'ready' }
  'empty'
}
function CredentialReminder {
  $folder = Split-Path $CredentialsFile
  switch (CredentialState) {
    'ready' { Write-Host "  Firefox signing key: in place ($CredentialsFile)" -ForegroundColor Green }
    default {
      Write-Host ''
      Write-Host '  ACTION: put your Firefox signing key in place (needed only to sign a new version).' -ForegroundColor Yellow
      Write-Host "  Folder: $folder" -ForegroundColor Yellow
      Write-Host '  Either:' -ForegroundColor Yellow
      Write-Host "    a) copy your amo-credentials.txt (e.g. from the thumbdrive) into that folder, replacing the empty one," -ForegroundColor Yellow
      Write-Host '       then delete it from the thumbdrive; or' -ForegroundColor Yellow
      Write-Host "    b) run:  notepad `"$CredentialsFile`"" -ForegroundColor Yellow
      Write-Host '       and paste the two values from your password manager after the = signs:' -ForegroundColor Yellow
      Write-Host '         AMO_JWT_ISSUER=user:12345678:123' -ForegroundColor Yellow
      Write-Host '         AMO_JWT_SECRET=<the long secret>' -ForegroundColor Yellow
      Write-Host '  Check it afterwards with:  Setup.cmd -CheckCredentialsOnly' -ForegroundColor Yellow
    }
  }
}

Step 'Firefox signing key'
if (-not (Test-Path $CredentialsFile)) {
  New-Item -ItemType Directory -Force -Path (Split-Path $CredentialsFile) | Out-Null
  [IO.File]::WriteAllText($CredentialsFile, "AMO_JWT_ISSUER=`r`nAMO_JWT_SECRET=`r`n")
  Write-Host "  created an empty $CredentialsFile"
}
CredentialReminder
if ($CheckCredentialsOnly) { exit 0 }
if ((CredentialState) -ne 'ready') { Write-Host '  (You can do that now, while the rest of setup runs.)' -ForegroundColor Yellow }

# ---------------------------------------------------------------- prerequisites
Step 'Checking prerequisites'
$goV   = if ($ForceInstallTools) { $null } else { ToolVersion 'go'   { if ((go version) -match 'go(\d+\.\d+(\.\d+)?)') { [version]$Matches[1] } } }
$nodeV = if ($ForceInstallTools) { $null } else { ToolVersion 'node' { [version]((node --version).TrimStart('v')) } }
$gitV  = if ($ForceInstallTools) { $null } else { ToolVersion 'git'  { if ((git --version) -match '(\d+\.\d+\.\d+)') { [version]$Matches[1] } } }
Write-Host ("  Git:  " + $(if ($gitV) { "$gitV found" } else { 'missing' }))
Write-Host ("  Go:   " + $(if ($goV) { "$goV found" + $(if ($goV -lt $MinGo) { " (too old, need $MinGo+)" }) } else { 'missing' }))
Write-Host ("  Node: " + $(if ($nodeV) { "$nodeV found" + $(if ($nodeV -lt $MinNode) { " (too old, need $MinNode+)" }) } else { 'missing' }))

if (-not $gitV) {
  Step 'Installing Git (MinGit, per user)'
  $rel = Invoke-RestMethod -UseBasicParsing -Uri 'https://api.github.com/repos/git-for-windows/git/releases/latest' -Headers @{ 'User-Agent' = 'tabitis-dev-setup' }
  $pattern = if ($arch -eq 'arm64') { '^MinGit-[\d.]+(\.windows\.\d+)?-arm64\.zip$' } else { '^MinGit-[\d.]+(\.windows\.\d+)?-64-bit\.zip$' }
  $asset = $rel.assets | Where-Object { $_.name -match $pattern } | Select-Object -First 1
  if (-not $asset) { throw "Couldn't find a MinGit download in the latest Git for Windows release. Install Git from https://git-scm.com and run this again." }
  $sha = if ($asset.digest -match '^sha256:([0-9a-f]{64})$') { $Matches[1] } else { $null }
  $dest = Join-Path $ToolsDir 'git'
  Unzip (Download $asset.browser_download_url $sha) $dest
  UseDir (Join-Path $dest 'cmd')
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'Git install failed.' }
  Write-Host "  $(git --version)"
}

if (-not $goV -or $goV -lt $MinGo) {
  Step 'Installing Go (per user)'
  $rel = (Invoke-RestMethod -UseBasicParsing -Uri 'https://go.dev/dl/?mode=json') | Where-Object stable | Select-Object -First 1
  $f = $rel.files | Where-Object { $_.os -eq 'windows' -and $_.arch -eq $arch -and $_.kind -eq 'archive' } | Select-Object -First 1
  if (-not $f) { throw "No Go download found for windows/$arch." }
  Unzip (Download "https://go.dev/dl/$($f.filename)" $f.sha256) (Join-Path $ToolsDir 'go-unzip')
  $dest = Join-Path $ToolsDir 'go'
  if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
  Move-Item (Join-Path $ToolsDir 'go-unzip\go') $dest; Remove-Item -Recurse -Force (Join-Path $ToolsDir 'go-unzip')
  UseDir (Join-Path $dest 'bin')
  Write-Host "  $(go version)"
}

if (-not $nodeV -or $nodeV -lt $MinNode) {
  Step 'Installing Node LTS (per user)'
  $rel = (Invoke-RestMethod -UseBasicParsing -Uri 'https://nodejs.org/dist/index.json') | Where-Object { $_.lts } | Select-Object -First 1
  $name = "node-$($rel.version)-win-$nodeArch"
  $sums = (Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/$($rel.version)/SHASUMS256.txt").Content
  $line = ($sums -split "`n") | Where-Object { $_ -match "\s$([regex]::Escape($name)).zip$" } | Select-Object -First 1
  if (-not $line) { throw "No checksum published for $name.zip." }
  Unzip (Download "https://nodejs.org/dist/$($rel.version)/$name.zip" ($line -split '\s+')[0]) (Join-Path $ToolsDir 'node-unzip')
  $dest = Join-Path $ToolsDir 'node'
  if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
  Move-Item (Join-Path $ToolsDir "node-unzip\$name") $dest; Remove-Item -Recurse -Force (Join-Path $ToolsDir 'node-unzip')
  UseDir $dest
  Write-Host "  node $(node --version)"
}

# ---------------------------------------------------------------- repo
Step "Restoring the repo to $Target"
$bundle = Join-Path $Pkg 'tabitis.bundle'
if (-not (Test-Path $bundle)) { throw "tabitis.bundle not found next to this script ($Pkg)." }
$ErrorActionPreference = 'Continue'   # git reports progress on stderr
if (Test-Path (Join-Path $Target '.git')) {
  # A re-run: carry on only if it's this same repo with nothing uncommitted,
  # and the bundle's history extends it (fast-forward).
  $bundleHead = ((git bundle list-heads $bundle HEAD) -split ' ')[0]
  $ours = git -C $Target rev-list --max-parents=0 HEAD
  $theirs = git -C $Target rev-list --max-parents=0 $bundleHead 2>$null
  if (-not $theirs) { git -C $Target fetch --quiet $bundle 2>$null; $theirs = git -C $Target rev-list --max-parents=0 $bundleHead 2>$null }
  if (-not $theirs -or ($ours -ne $theirs)) { $ErrorActionPreference = 'Stop'; throw "$Target holds a different git repo. Move it aside, or pass -Target <another folder>." }
  if (git -C $Target status --porcelain) { $ErrorActionPreference = 'Stop'; throw "$Target has uncommitted changes. Commit or move them, then run this again." }
  git -C $Target merge --quiet --ff-only $bundleHead
  if ($LASTEXITCODE -ne 0) { $ErrorActionPreference = 'Stop'; throw "$Target has commits the package doesn't, so it can't be updated in place. Move it aside, or pass -Target <another folder>." }
  Write-Host '  existing repo found: same project, updated from the package'
} else {
  git clone --quiet $bundle $Target
  if ($LASTEXITCODE -ne 0) { $ErrorActionPreference = 'Stop'; throw 'git clone from the bundle failed.' }
  git -C $Target remote remove origin   # the bundle file isn't a remote to keep
}
$ErrorActionPreference = 'Stop'

$identity = Join-Path $Pkg 'dev-identity.txt'
if (Test-Path $identity) {
  $id = @{}; Get-Content $identity | ForEach-Object { if ($_ -match '^(name|email)=(.+)$') { $id[$Matches[1]] = $Matches[2].Trim() } }
  if ($id.name)  { git -C $Target config user.name  $id.name }
  if ($id.email) { git -C $Target config user.email $id.email }
  Write-Host "  commit author for this repo: $($id.name) <$($id.email)>"
}
foreach ($d in @('.keys', 'release\xpi')) {
  $src = Join-Path $Pkg $d
  if (Test-Path $src) {
    New-Item -ItemType Directory -Force -Path (Join-Path $Target $d) | Out-Null
    Copy-Item -Recurse -Force (Join-Path $src '*') (Join-Path $Target $d)
    Write-Host "  restored $d"
  }
}
Write-Host "  $(git -C $Target log --oneline -1)  ($((git -C $Target rev-list --count HEAD)) commits)"


# ---------------------------------------------------------------- build + test
if ($OfflineGo) {
  $mods = Join-Path $Pkg 'go-modules'
  if (-not (Test-Path $mods)) { throw "-OfflineGo needs the go-modules folder in the package ($mods)." }
  $env:GOPROXY = 'file:///' + ($mods -replace '\\', '/')
  $env:GOSUMDB = 'off'    # go.sum in the repo still checks every module's hash
  $env:GOTOOLCHAIN = 'local'
  Write-Host "  Go libraries from the package (offline): $mods"
}
Step 'Building, testing and packaging (package.ps1)'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Target 'package.ps1')
if ($LASTEXITCODE -ne 0) { throw 'package.ps1 failed.' }
Step 'Sandbox install test (test-package.ps1)'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Target 'test-package.ps1')
if ($LASTEXITCODE -ne 0) { throw 'test-package.ps1 failed.' }

if ($InstallHelper) {
  Step 'Installing this build for the browsers'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Target 'installer\install.ps1')
}

Step 'Done'
Write-Host "Repo:  $Target"
Write-Host "Tools: $ToolsDir (only the ones that were missing)"
if (-not $NoPathChange) { Write-Host 'Open a NEW terminal so it picks up the PATH changes.' }
CredentialReminder
if ($log) { Stop-Transcript | Out-Null; Write-Host "Log: $log" }
