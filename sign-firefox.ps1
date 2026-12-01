<#
.SYNOPSIS
  Signs the Firefox build as an unlisted add-on on addons.mozilla.org, so it
  installs permanently on any Firefox.

.DESCRIPTION
  Reads the AMO API credentials from a file outside the repo (default
  %USERPROFILE%\.tabitis\amo-credentials.txt):
      AMO_JWT_ISSUER=user:12345678:123
      AMO_JWT_SECRET=<secret>
  and hands them to web-ext through environment variables for this process
  only. They are never printed or put on a command line.

  Uploads extension\dist\<target> (the code only) to Mozilla. Writes the
  signed .xpi to release\xpi\ (named after the AMO entry). Each version can be
  signed once: bump the version in the target's platform manifest first.
      -Target firefox          (default) desktop add-on, src\desktop\manifest.platform.json
      -Target firefox-android  Tabitis for Android, src\android\manifest.platform.json
#>
param(
  [ValidateSet('firefox', 'firefox-android')][string]$Target = 'firefox',
  [string]$CredentialsFile = (Join-Path $env:USERPROFILE '.tabitis\amo-credentials.txt')
)
$ErrorActionPreference = 'Stop'
$root = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$src = Join-Path $root "extension\dist\$Target"
$out = Join-Path $root 'release\xpi'

if (-not (Test-Path (Join-Path $src 'manifest.json'))) { throw "No $Target build at $src. Run build.ps1 first." }
if (-not (Test-Path $CredentialsFile)) { throw "Credentials file not found: $CredentialsFile" }

$creds = @{}
foreach ($line in Get-Content $CredentialsFile) {
  if ($line -match '^\s*(AMO_JWT_ISSUER|AMO_JWT_SECRET)\s*=\s*(.*?)\s*$') { $creds[$Matches[1]] = $Matches[2] }
}
# Check the shape only; never echo the values.
if ($creds['AMO_JWT_ISSUER'] -notmatch '^user:\d+:\d+$') { throw "AMO_JWT_ISSUER in $CredentialsFile is missing or doesn't look like user:<digits>:<digits>." }
if (-not $creds['AMO_JWT_SECRET'] -or $creds['AMO_JWT_SECRET'].Length -lt 32) { throw "AMO_JWT_SECRET in $CredentialsFile is missing or too short." }

$manifest = Get-Content -Raw (Join-Path $src 'manifest.json') | ConvertFrom-Json
$version = $manifest.version
$started = Get-Date
Write-Host "Signing $($manifest.name) $version ($Target, unlisted). This uploads the extension code to addons.mozilla.org."

New-Item -ItemType Directory -Force -Path $out | Out-Null
$env:WEB_EXT_API_KEY = $creds['AMO_JWT_ISSUER']
$env:WEB_EXT_API_SECRET = $creds['AMO_JWT_SECRET']
$creds.Clear()
try {
  $ErrorActionPreference = 'Continue'  # npm writes notices to stderr
  & npx --yes web-ext sign --channel=unlisted --source-dir $src --artifacts-dir $out
  $code = $LASTEXITCODE
} finally {
  $ErrorActionPreference = 'Stop'
  Remove-Item Env:WEB_EXT_API_KEY, Env:WEB_EXT_API_SECRET -ErrorAction SilentlyContinue
}
if ($code -ne 0) { throw "web-ext sign failed (exit $code). If it says the version already exists, bump the version and rebuild." }

# The file is named after the AMO entry, not the add-on, so take the one this run wrote.
$xpi = Get-ChildItem $out -Filter "*-$version.xpi" | Where-Object { $_.LastWriteTime -ge $started.AddSeconds(-2) } |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $xpi) { throw "Signing reported success but no .xpi for $version is in $out." }
Write-Host "Signed: $($xpi.FullName)"
