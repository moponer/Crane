#!/usr/bin/env pwsh
<#
.SYNOPSIS
  C0 capability probe for local third-party CLI agents (MCO-compatible C0).
  Detect binary -> read version -> non-destructive auth check. Read-only.

.USAGE
  pwsh scripts/probe-cli-agents.ps1
  pwsh scripts/probe-cli-agents.ps1 -Json
#>
[CmdletBinding()]
param([switch]$Json)

$ErrorActionPreference = 'SilentlyContinue'

# ---- noise filter: some CLIs print console codepage banners to stdout/stderr ----
function Clean-Output([string]$text) {
  if (-not $text) { return '' }
  $lines = $text -split "`r?`n"
  $drop = @(
    '^Console code pages',
    '^The TUI will request',
    '^cmd\.exe /c "chcp',
    '^$'
  )
  ($lines | Where-Object { $l = $_; -not ($drop | Where-Object { $l -match $_ }) }) -join "`n"
}

function Run-Tool([string]$exe, [string[]]$argv) {
  try {
    $raw = & $exe @argv 2>&1 | Out-String
    return (Clean-Output $raw).Trim()
  } catch { return $null }
}

$extraPaths = @(
  (Join-Path $env:LOCALAPPDATA 'AtomCode\atomcode.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\ai.opencode.desktop\resources\opencode-cli.exe'),
  (Join-Path $env:APPDATA 'npm\codebuddy.cmd'),
  (Join-Path $env:APPDATA 'npm\codebuddy.ps1'),
  (Join-Path $env:LOCALAPPDATA 'npm\codebuddy.cmd')
)

function Resolve-Tool([string[]]$names) {
  $found = New-Object System.Collections.Generic.List[string]
  foreach ($n in $names) {
    $cmd = Get-Command $n -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd -and $cmd.Source) { [void]$found.Add([string]$cmd.Source) }
  }
  foreach ($p in $extraPaths) {
    if (-not (Test-Path $p)) { continue }
    $leaf = Split-Path -Leaf $p
    foreach ($n in $names) {
      # match e.g. atomcode(.exe) OR opencode-cli.exe (leaf starts with the tool name)
      if ($leaf -match ("^" + [regex]::Escape($n) + "([-_][A-Za-z]+)?(\.[A-Za-z]+)?$")) { [void]$found.Add($p) }
    }
  }
  $arr = @($found | Select-Object -Unique)
  return ,$arr
}

function Get-Ver([string]$text) {
  if (-not $text) { return $null }
  $m = [regex]::Match($text, '(\d+\.\d+\.\d+)')
  if ($m.Success) { return $m.Groups[1].Value } else { return $null }
}

$results = @()

# ============ AtomCode ============
$r = [ordered]@{ provider='atomcode'; display_name='AtomCode'; binary='atomcode';
  candidates=@(); path=$null; version=$null; c0_binary=$false; c0_version=$false; c0_auth=$false;
  c0_status='FAIL'; auth_state='unknown'; auth_detail=$null; capabilities=@();
  install_hint='terminal AI coding agent (AtomGit/Huawei)'; }
$c = Resolve-Tool @('atomcode')
$r.candidates = $c
if ($c.Count -gt 0) {
  $r.path = $c[0]
  $r.c0_binary = $true
  $r.version = Get-Ver (Run-Tool $r.path @('--version'))
  $r.c0_version = [bool]$r.version
  $statusOut = Run-Tool $r.path @('status')
  if ($statusOut -match 'Logged in as[:\s]*([^\r\n]+)') {
    $r.c0_auth = $true; $r.auth_state = 'logged_in'; $r.auth_detail = $matches[1].Trim()
  } elseif ($statusOut -match 'not logged|未登录|unauthenticated|no auth') {
    $r.auth_state = 'logged_out'; $r.auth_detail = 'run: atomcode login'
  } else {
    $r.auth_state = 'unknown'; $r.auth_detail = (($statusOut -split "`n") | Select-Object -First 2) -join ' | '
  }
  $help = Run-Tool $r.path @('--help')
  if ($help -match '-p, --prompt') { $r.capabilities += 'C1' }
  if (($help -match '--output-format') -and ($help -match 'jsonl')) { $r.capabilities += 'C2' }
  if ($help -match '\breview\b') { $r.capabilities += 'review-json' }
}
$r.c0_status = if ($r.c0_binary -and $r.c0_version -and $r.c0_auth) { 'PASS' }
  elseif ($r.c0_binary -and $r.c0_version) { 'CONDITIONAL' } else { if ($r.c0_binary) {'FAIL'} else {'MISSING'} }
$results += [pscustomobject]$r

# ============ OpenCode ============
$r = [ordered]@{ provider='opencode'; display_name='OpenCode'; binary='opencode';
  candidates=@(); path=$null; version=$null; c0_binary=$false; c0_version=$false; c0_auth=$false;
  c0_status='FAIL'; auth_state='unknown'; auth_detail=$null; capabilities=@();
  install_hint='desktop bundles resources\opencode-cli.exe'; }
$c = Resolve-Tool @('opencode')
$r.candidates = $c
if ($c.Count -gt 0) {
  $r.path = $c[0]
  $r.c0_binary = $true
  $r.version = Get-Ver (Run-Tool $r.path @('--version'))
  $r.c0_version = [bool]$r.version
  $authOut = Run-Tool $r.path @('auth','list')
  if ($authOut -match '(?i)(anthropic|openai|opencode|oauth|api[_-]?key|environment)\b' -and $authOut -notmatch '(?i)no (credentials|accounts)') {
    $r.c0_auth = $true; $r.auth_state = 'logged_in'; $r.auth_detail = (($authOut -split "`n") | Select-Object -First 4) -join ' | '
  } elseif ($authOut -match '(?i)no (credentials|accounts)|not authenticated') {
    $r.auth_state = 'logged_out'; $r.auth_detail = 'run: opencode auth login'
  } else {
    $r.auth_state = 'unknown'; $r.auth_detail = (($authOut -split "`n") | Select-Object -First 2) -join ' | '
  }
  $help = Run-Tool $r.path @('--help')
  if ($help -match '\bacp\b') { $r.capabilities += 'ACP' }
  if ($help -match '(?m)^\s+run\b') { $r.capabilities += 'C1' }
  if ($help -match '\bserve\b') { $r.capabilities += 'serve' }
}
$r.c0_status = if ($r.c0_binary -and $r.c0_version -and $r.c0_auth) { 'PASS' }
  elseif ($r.c0_binary -and $r.c0_version) { 'CONDITIONAL' } else { if ($r.c0_binary) {'FAIL'} else {'MISSING'} }
$results += [pscustomobject]$r

# ============ CodeBuddy ============
$r = [ordered]@{ provider='codebuddy'; display_name='CodeBuddy'; binary='codebuddy';
  candidates=@(); path=$null; version=$null; c0_binary=$false; c0_version=$false; c0_auth=$false;
  c0_status='FAIL'; auth_state='unknown'; auth_detail=$null; capabilities=@();
  install_hint='npm i -g @tencent-ai/codebuddy-code'; }
$c = Resolve-Tool @('codebuddy')
$r.candidates = $c
if ($c.Count -gt 0) {
  $r.path = $c[0]
  $r.c0_binary = $true
  $r.version = Get-Ver (Run-Tool $r.path @('--version'))
  $r.c0_version = [bool]$r.version
  $help = Run-Tool $r.path @('--help')
  if ($help -match '(-p[, ]|--print|--headless|--output-format)') { $r.capabilities += 'C1' }
  if ($help -match 'json') { $r.capabilities += 'C2' }
  $r.auth_state = 'unknown'; $r.auth_detail = 'verify via `codebuddy --help` / login'
}
$r.c0_status = if ($r.c0_binary -and $r.c0_version) { 'CONDITIONAL' } else { 'MISSING' }
$results += [pscustomobject]$r

# ---- output ----
if ($Json) {
  $results | ConvertTo-Json -Depth 6
} else {
  $rows = foreach ($x in $results) {
    [pscustomobject]@{
      provider   = $x.provider
      version    = $x.version
      path       = $x.path
      c0_status  = $x.c0_status
      auth       = $x.auth_state
      capability = ($x.capabilities -join ',')
    }
  }
  $rows | Format-Table -AutoSize | Out-String -Width 220
  "auth_detail:"
  foreach ($x in $results) { "  {0,-10} {1}" -f $x.provider, $x.auth_detail }
  "`ninstall_hint:"
  foreach ($x in $results) { "  {0,-10} {1}" -f $x.provider, $x.install_hint }
}
