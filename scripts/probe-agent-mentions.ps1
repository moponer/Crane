#!/usr/bin/env pwsh
# Probe: does the engine expose our reviewer recipes as delegate-able agent mentions?
$ErrorActionPreference = 'Stop'
$eng = (Resolve-Path "apps\desktop\src\bin\crane-engine.exe").Path
$root = Join-Path $env:TEMP 'crane-mentions-probe'
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $eng
$psi.Arguments = 'acp'
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$psi.WorkingDirectory = (Get-Location).Path
$psi.EnvironmentVariables['GOOSE_PATH_ROOT'] = $root
$psi.EnvironmentVariables['GOOSE_SERVER__SECRET_KEY'] = 'probe'
$p = [System.Diagnostics.Process]::Start($psi)
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Send-Msg([hashtable]$obj) {
  $json = ConvertTo-Json $obj -Compress -Depth 12
  $bytes = $utf8.GetBytes($json + "`n")
  $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
  $p.StandardInput.BaseStream.Flush()
}
function Read-Msg([int]$ms) {
  $task = $p.StandardOutput.ReadLineAsync()
  if ($task.Wait($ms)) { return $task.Result }
  return $null
}
function Read-Id([int]$id, [int]$ms) {
  $deadline = (Get-Date).AddMilliseconds($ms)
  while ((Get-Date) -lt $deadline) {
    $line = Read-Msg 1000
    if ($line -and $line -match ('"id":' + $id + '[,}]')) { return $line }
  }
  return $null
}

try {
  Send-Msg @{ jsonrpc='2.0'; id=1; method='initialize'; params=@{ protocolVersion=1; clientInfo=@{name='probe';version='1'}; clientCapabilities=@{} } }
  $null = Read-Msg 10000
  Send-Msg @{ jsonrpc='2.0'; method='notifications/initialized' }
  $cwd = (Get-Location).Path
  Send-Msg @{ jsonrpc='2.0'; id=2; method='_goose/unstable/agent-mentions/list'; params=@{ cwd=$cwd } }
  $line = Read-Id 2 15000
  if ($null -eq $line) { Write-Output 'NO RESPONSE'; exit }
  $obj = $line | ConvertFrom-Json
  if ($obj.error) { Write-Output "ERROR: $($obj.error.message)"; exit }
  $items = $obj.result.agents
  Write-Output "mentions count: $(@($items).Count)"
  $reviewers = @($items) | Where-Object { $_.name -like 'reviewer-*' } | ForEach-Object { "$($_.name) [$($_.sourceType)]" }
  Write-Output "reviewer mentions:"
  $reviewers | ForEach-Object { "  $_" }
  Write-Output "mention fields (first reviewer):"
  $first = @($items) | Where-Object { $_.name -like 'reviewer-*' } | Select-Object -First 1
  if ($first) { $first | Format-List name, mention, sourceType, sourcePath | Out-String | Write-Output }
} finally {
  try { $p.StandardInput.Close() } catch {}
  Start-Sleep -Milliseconds 200
  try { $p.Kill() } catch {}
}
