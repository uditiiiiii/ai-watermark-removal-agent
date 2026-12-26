param([ValidateRange(1, 65535)][int]$Port = 4178, [switch]$SetPassword)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if ($SetPassword -or -not $env:DASHBOARD_PASSWORD) {
  $dashboardSecret = Read-Host 'Dashboard password (at least 16 characters)' -AsSecureString
  $env:DASHBOARD_PASSWORD = [System.Net.NetworkCredential]::new('', $dashboardSecret).Password
}
if ($env:DASHBOARD_PASSWORD.Length -lt 16) { throw 'Use a dashboard password of at least 16 characters.' }
$env:DASHBOARD_REQUIRE_PASSWORD = '1'
if (-not (Test-Path -LiteralPath 'node_modules')) {
  pnpm install --frozen-lockfile
}
$env:WATERMARK_AGENT_PORT = "$Port"
node src/server.js
exit $LASTEXITCODE
