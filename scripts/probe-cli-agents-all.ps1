#!/usr/bin/env pwsh
<#
.SYNOPSIS
  MCO-style C0 capability probe for ALL configured CLI agents.
  Reads scripts/cli-agents.json; detects binary, version, auth state for every adapter.
  Adding a new CLI = adding one JSON entry; no script change.

.USAGE
  pwsh scripts/probe-cli-agents-all.ps1 [-Json] [-Only name1,name2]
#>
[CmdletBinding()]
param([switch]$Json, [string]$Only)

$ErrorActionPreference = 'SilentlyContinue'
$configPath = Join-Path $PSScriptRoot 'cli-agents.json'
$config = Get-Content $configPath -Raw | ConvertFrom-Json

function Expand-Env([string]$p) {
  [System.Environment]::ExpandEnvironmentVariables($p)
}
function Clean-Out([string]$t) {
  if (-not $t) { return '' }
  ($t -split "`r?`n" | Where-Object {
    $_ -notmatch '^Console code pages' -and $_ -notmatch '^The TUI will request' -and
    $_ -notmatch '^cmd\.exe /c "chcp'
  }) -join "`n"
}
function Run-Tool([string]$exe, [string[]]$argv) {
  try { return (Clean-Out (& $exe @argv 2>&1 | Out-String)).Trim() } catch { return $null }
}
function Resolve-Adapter([object]$a) {
  foreach ($c in @($a.command)) {
    $cmd = Get-Command $c -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd -and $cmd.Source) { return [string]$cmd.Source }
  }
  foreach ($p in @($a.extra_paths)) {
    if (-not $p) { continue }
    $expanded = Expand-Env $p
    if ($expanded -and (Test-Path $expanded)) { return $expanded }
  }
  return $null
}

$names = @($config.adapters.PSObject.Properties.Name)
if ($Only) { $names = $names | Where-Object { $Only -split '[,;]' -contains $_ } }

$rows = foreach ($name in $names) {
  $a = $config.adapters.$name
  $bin = Resolve-Adapter $a
  $row = [ordered]@{
    provider = $name; display_name = $a.display_name; path = $bin
    version = $null; c0_binary = $false; c0_version = $false; c0_auth = $false
    c0_status = 'MISSING'; auth_state = 'unknown'; auth_detail = $null
  }
  if ($bin) {
    $row.c0_binary = $true
    $v = Run-Tool $bin @($a.version_flag)
    $m = [regex]::Match($v, '(\d+\.\d+(\.\d+)?)')
    $row.version = if ($m.Success) { $m.Groups[1].Value } else { ($v -split "`n" | Select-Object -First 1) }
    $row.c0_version = [bool]$row.version
    $auth = Run-Tool $bin @($a.auth_check)
    if ($a.auth_ok_regex -and $auth -match $a.auth_ok_regex) {
      $row.c0_auth = $true; $row.auth_state = 'logged_in'
      $row.auth_detail = (($auth -split "`n") | Select-Object -First 2) -join ' | '
    } elseif ($auth -match '(?i)not logged|unauthenticated|401|auth required|未登录') {
      $row.auth_state = 'logged_out'; $row.auth_detail = (($auth -split "`n") | Select-Object -First 2) -join ' | '
    } else {
      $row.auth_state = 'unknown'; $row.auth_detail = (($auth -split "`n") | Select-Object -First 2) -join ' | '
    }
    $row.c0_status = if ($row.c0_binary -and $row.c0_version -and $row.c0_auth) { 'PASS' }
      elseif ($row.c0_binary -and $row.c0_version) { 'CONDITIONAL' } else { 'FAIL' }
  }
  [pscustomobject]$row
}

if ($Json) {
  $rows | ConvertTo-Json -Depth 6
} else {
  $rows | Format-Table provider, version, c0_status, auth_state, path -AutoSize | Out-String -Width 240
  "auth_detail:"
  foreach ($r in $rows) { "  {0,-12} {1}" -f $r.provider, $r.auth_detail }
}
