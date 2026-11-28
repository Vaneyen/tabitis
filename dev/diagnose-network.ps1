<#
.SYNOPSIS
  Read-only network and DNS diagnosis for a Tabitis dev machine. Changes
  nothing. Writes network-diagnosis.txt next to this script.

.DESCRIPTION
  Background: Setup.cmd failed when Go fetched modernc.org/sqlite from
  proxy.golang.org: "dial tcp 192.179.26.141:443: connectex: An attempt was
  made to access a socket in a way forbidden by its access permissions."
  nslookup proxy.golang.org timed out. ipconfig /all listed only IPv6 DNS
  servers. Browsers work (they may use their own DNS over HTTPS).

  This collects what's needed to tell apart: a dead IPv6 DNS server with no
  IPv4 fallback, a hosts-file or security-product redirect, a firewall rule
  blocking go.exe, a proxy or VPN.
#>
[CmdletBinding()]   # unknown options are an error, not silently ignored
param([string[]]$Names = @('proxy.golang.org', 'sum.golang.org', 'registry.npmjs.org', 'addons.mozilla.org', 'github.com'))
$ErrorActionPreference = 'Continue'
$here = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$out = Join-Path $here 'network-diagnosis.txt'
$sb = New-Object System.Text.StringBuilder
function Section([string]$t) { [void]$sb.AppendLine(''); [void]$sb.AppendLine("===== $t") ; Write-Host "== $t" -ForegroundColor Cyan }
function Add($x) { [void]$sb.AppendLine((($x | Out-String -Width 200).TrimEnd())) }
function Run([scriptblock]$b) { try { Add (& $b 2>&1) } catch { Add "ERROR: $($_.Exception.Message)" } }

Section 'Machine'
Add "Time: $(Get-Date -Format o)"
Run { [Environment]::OSVersion.VersionString }
Run { "PowerShell $($PSVersionTable.PSVersion)" }

Section 'Adapters that are up'
Run { Get-NetAdapter | Where-Object Status -eq 'Up' | Select-Object Name, InterfaceDescription, InterfaceIndex, LinkSpeed | Format-Table -AutoSize }

Section 'DNS servers per adapter (IPv4 and IPv6)'
Run { Get-DnsClientServerAddress | Where-Object { $_.ServerAddresses } | Select-Object InterfaceAlias, InterfaceIndex, AddressFamily, ServerAddresses | Format-Table -AutoSize }

Section 'DNS over HTTPS configured in Windows'
Run { Get-DnsClientDohServerAddress | Format-Table -AutoSize }

Section 'IP addresses and default routes'
Run { Get-NetIPAddress | Where-Object { $_.PrefixOrigin -ne 'WellKnown' } | Select-Object InterfaceAlias, AddressFamily, IPAddress, PrefixOrigin | Format-Table -AutoSize }
Run { Get-NetRoute -DestinationPrefix '0.0.0.0/0', '::/0' -ErrorAction SilentlyContinue | Select-Object InterfaceAlias, DestinationPrefix, NextHop, RouteMetric | Format-Table -AutoSize }

Section 'Raw connectivity, no DNS involved (TCP 443)'
foreach ($t in @(@('1.1.1.1', 'Cloudflare IPv4'), @('8.8.8.8', 'Google IPv4'), @('2606:4700:4700::1111', 'Cloudflare IPv6'), @('2001:4860:4860::8888', 'Google IPv6'))) {
  Run { $r = Test-NetConnection -ComputerName $t[0] -Port 443 -WarningAction SilentlyContinue; "$($t[1]) $($t[0]): TcpTestSucceeded=$($r.TcpTestSucceeded)" }
}

Section 'Each configured DNS server, asked directly'
$servers = (Get-DnsClientServerAddress | ForEach-Object ServerAddresses) | Select-Object -Unique
foreach ($s in $servers) {
  foreach ($n in @('proxy.golang.org')) {
    Run { $r = Resolve-DnsName $n -Server $s -DnsOnly -QuickTimeout -ErrorAction Stop; "server $s -> $n : " + (($r | Where-Object { $_.IPAddress } | ForEach-Object IPAddress) -join ', ') }
  }
}

Section 'Name lookups: Windows resolver (what Go uses) vs public DNS'
foreach ($n in $Names) {
  Run { $r = Resolve-DnsName $n -ErrorAction Stop; "system  $n -> " + (($r | Where-Object { $_.IPAddress } | ForEach-Object IPAddress) -join ', ') }
  Run { $r = Resolve-DnsName $n -Server 1.1.1.1 -DnsOnly -ErrorAction Stop; "1.1.1.1 $n -> " + (($r | Where-Object { $_.IPAddress } | ForEach-Object IPAddress) -join ', ') }
}

Section 'DNS client cache entries for golang'
Run { Get-DnsClientCache | Where-Object Entry -like '*golang*' | Format-Table -AutoSize }

Section 'hosts file (non-comment lines)'
Run { Get-Content "$env:SystemRoot\System32\drivers\etc\hosts" | Where-Object { $_ -and $_ -notmatch '^\s*#' } }

Section 'Proxy settings'
Run { netsh winhttp show proxy }
Run { Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' | Select-Object ProxyEnable, ProxyServer, AutoConfigURL | Format-List }
Run { Get-ChildItem Env: | Where-Object Name -match 'proxy' | Format-Table -AutoSize }

Section 'HTTPS reachability with curl.exe (any program, not just Go)'
foreach ($u in @('https://proxy.golang.org', 'https://registry.npmjs.org', 'https://addons.mozilla.org')) {
  Run { "$u -> " + ((curl.exe -sS -o NUL -w '%{http_code} via %{remote_ip}' --max-time 15 $u) 2>&1) }
}

Section 'Go'
Run { (Get-Command go -ErrorAction Stop).Source }
Run { go version }
Run { go env GOPROXY GOSUMDB GOFLAGS GOTOOLCHAIN GOMODCACHE HTTPS_PROXY HTTP_PROXY NO_PROXY }

Section 'Firewall rules naming go, node or git (outbound blocks matter most)'
Run {
  $apps = Get-NetFirewallApplicationFilter -ErrorAction Stop | Where-Object { $_.Program -match '\\(go|node|git)\.exe$' }
  foreach ($a in $apps) { $r = $a | Get-NetFirewallRule; "$($r.DisplayName) | $($r.Direction) | $($r.Action) | Enabled=$($r.Enabled) | $($a.Program)" }
  if (-not $apps) { 'none found' }
}
Run { Get-NetFirewallProfile | Select-Object Name, Enabled, DefaultOutboundAction | Format-Table -AutoSize }

Section 'Security products registered with Windows'
Run { Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction Stop | Select-Object displayName, productState | Format-Table -AutoSize }
Run { Get-CimInstance -Namespace root/SecurityCenter2 -ClassName FirewallProduct -ErrorAction SilentlyContinue | Select-Object displayName | Format-Table -AutoSize }

Section 'VPN-looking adapters and services'
Run { Get-NetAdapter | Where-Object { $_.InterfaceDescription -match 'VPN|TAP|WireGuard|Tunnel|Zscaler|Cisco|Fortinet|Proton|Nord|Express|Tailscale|ZeroTier' } | Select-Object Name, InterfaceDescription, Status | Format-Table -AutoSize }
Run { Get-Service | Where-Object { $_.Status -eq 'Running' -and $_.DisplayName -match 'VPN|WireGuard|Tailscale|ZeroTier|DNS|Filter|Shield|Guard' } | Select-Object Name, DisplayName | Format-Table -AutoSize }

[IO.File]::WriteAllText($out, $sb.ToString())
Write-Host "`nWrote $out" -ForegroundColor Green
