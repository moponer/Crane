#requires -Version 5.1
<#
.SYNOPSIS
  Windows installer smoke test: install -> install again (overwrite) -> verify -> uninstall.

.DESCRIPTION
  Verifies the exact regression we hit in 2026-11: running the NSIS installer a
  second time must exit 0 and rewrite the install directory. The old uninstaller
  can fail with `--updated`, so the installer must degrade to an overwrite
  instead of aborting.

  The test installs into a dedicated directory (default
  %LOCALAPPDATA%\CraneSmoke) and refuses to run when another Crane install is
  registered at a different location, or when Crane is running, unless -Force
  is passed.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/smoke-windows-installer.ps1

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/smoke-windows-installer.ps1 -SetupPath .\out\make\nsis\win32\x64\Crane-win32-x64-setup.exe -Force
#>
param(
  [string]$SetupPath = "",
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'CraneSmoke'),
  [switch]$Force,
  [int]$TimeoutSec = 600
)

$ErrorActionPreference = 'Stop'
$script:failures = New-Object System.Collections.Generic.List[string]

function Write-Step([string]$Message) {
  Write-Host "==> $Message" -ForegroundColor Cyan
}

function Assert-True([bool]$Condition, [string]$Message) {
  if ($Condition) {
    Write-Host "  PASS: $Message" -ForegroundColor Green
  } else {
    Write-Host "  FAIL: $Message" -ForegroundColor Red
    $script:failures.Add($Message)
  }
}

function Get-CraneInstallLocations {
  $locations = @()
  $roots = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
  )
  foreach ($root in $roots) {
    if (-not (Test-Path $root)) { continue }
    foreach ($key in Get-ChildItem $root -ErrorAction SilentlyContinue) {
      $props = Get-ItemProperty $key.PSPath -ErrorAction SilentlyContinue
      if ($props.DisplayName -like 'Crane*' -and $props.InstallLocation) {
        $locations += [pscustomobject]@{
          Key   = $key.PSChildName
          Name  = $props.DisplayName
          Path  = $props.InstallLocation.Trim('"')
          Uninstall = $props.UninstallString
        }
      }
    }
  }
  return $locations
}

function Invoke-Setup([string]$Setup, [string]$Dir) {
  if ($Dir -match '\s') {
    throw "InstallDir must not contain spaces for the NSIS /D switch: $Dir"
  }
  $process = Start-Process -FilePath $Setup -ArgumentList "/S /D=$Dir" -PassThru
  if (-not $process.WaitForExit($TimeoutSec * 1000)) {
    try { $process.Kill() } catch { }
    throw "installer timed out after $TimeoutSec s (a hidden dialog probably blocked silent mode)"
  }
  return $process.ExitCode
}

function Get-Sha256([string]$Path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $stream = $null
  try {
    $stream = [System.IO.File]::OpenRead($Path)
    return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '')
  } finally {
    if ($stream) { $stream.Dispose() }
    $sha.Dispose()
  }
}

function Test-Engine([string]$Dir) {
  $engine = Join-Path $Dir 'resources\bin\crane-engine.exe'
  if (-not (Test-Path $engine)) { return $null }
  $previous = $env:GOOSE_PATH_ROOT
  $env:GOOSE_PATH_ROOT = Join-Path $env:TEMP ('crane-smoke-' + [guid]::NewGuid().ToString('N'))
  try {
    $version = & $engine --version 2>&1 | Out-String
    return $version.Trim()
  } finally {
    if ($null -eq $previous) { Remove-Item Env:GOOSE_PATH_ROOT -ErrorAction SilentlyContinue }
    else { $env:GOOSE_PATH_ROOT = $previous }
  }
}

try {
  if (-not $SetupPath) {
    $SetupPath = Join-Path $PSScriptRoot '..\out\make\nsis\win32\x64\Crane-win32-x64-setup.exe'
  }
  $SetupPath = (Resolve-Path $SetupPath).Path
  Write-Step "Setup: $SetupPath"
  Write-Step "Install dir: $InstallDir"

  Assert-True (Test-Path $SetupPath) 'installer exists'
  if ($script:failures.Count -gt 0) { throw 'preconditions failed' }

  $running = Get-Process -Name Crane, crane-engine -ErrorAction SilentlyContinue
  if ($running -and -not $Force) {
    throw 'Crane is running. Close it first, or pass -Force (the installer will terminate it).'
  }

  $installs = Get-CraneInstallLocations
  $foreign = $installs | Where-Object { $_.Path -and ($_.Path -ne (Join-Path $InstallDir '') ) -and ($_.Path -ne $InstallDir) }
  if ($foreign -and -not $Force) {
    Write-Host 'Existing Crane installations were found:' -ForegroundColor Yellow
    $foreign | ForEach-Object { Write-Host "  $($_.Name) -> $($_.Path)" }
    throw 'Refusing to touch a real installation. Pass -Force to continue anyway.'
  }

  if (Test-Path $InstallDir) {
    Write-Step 'Removing previous smoke install directory'
    Remove-Item $InstallDir -Recurse -Force
  }

  Write-Step 'First install'
  $firstExit = Invoke-Setup $SetupPath $InstallDir
  Assert-True ($firstExit -eq 0) "first install exit code 0 (got $firstExit)"
  $appExe = Join-Path $InstallDir 'Crane.exe'
  Assert-True (Test-Path $appExe) 'Crane.exe exists after first install'
  $engineVersion = Test-Engine $InstallDir
  Assert-True ($engineVersion -like 'crane *') "bundled engine reports a crane version (got '$engineVersion')"

  $before = Get-Item $appExe -ErrorAction SilentlyContinue
  $beforeHash = if ($before) { Get-Sha256 $appExe } else { $null }
  # `smoke-marker.txt` is not part of the payload, so it proves the old directory
  # was replaced; app.asar proves extraction actually ran even when the old
  # uninstaller declined to run.
  $marker = Join-Path $InstallDir 'smoke-marker.txt'
  Set-Content -LiteralPath $marker -Value 'overwrite-install-marker' -Encoding ascii
  $asar = Join-Path $InstallDir 'resources\app.asar'
  Remove-Item -LiteralPath $asar -Force -ErrorAction SilentlyContinue

  Write-Step 'Second install (overwrite)'
  Start-Sleep -Seconds 1
  $secondExit = Invoke-Setup $SetupPath $InstallDir
  Assert-True ($secondExit -eq 0) "overwrite install exit code 0 (got $secondExit)"
  Assert-True (Test-Path $appExe) 'Crane.exe still exists after overwrite install'
  Assert-True (Test-Path $asar) 'payload was re-extracted (app.asar restored)'
  if (Test-Path $marker) {
    Write-Host '  INFO: old directory was not removed by the uninstaller; files were overwritten in place' -ForegroundColor Yellow
  }

  if ($beforeHash -and (Test-Path $appExe)) {
    $afterHash = Get-Sha256 $appExe
    Assert-True ($beforeHash -eq $afterHash) 'Crane.exe content is stable across same-build overwrite'
  }

  $engineAfter = Test-Engine $InstallDir
  Assert-True ($engineAfter -eq $engineVersion) 'bundled engine still runs after overwrite'

  Write-Step 'Uninstall (cleanup)'
  $uninstaller = Join-Path $InstallDir 'Uninstall Crane.exe'
  if (Test-Path $uninstaller) {
    $uninstallProcess = Start-Process -FilePath $uninstaller -ArgumentList "/S /currentuser _?=$InstallDir" -PassThru
    if (-not $uninstallProcess.WaitForExit($TimeoutSec * 1000)) {
      try { $uninstallProcess.Kill() } catch { }
      Assert-True $false 'uninstaller finished'
    } else {
      Assert-True ($uninstallProcess.ExitCode -eq 0) "uninstall exit code 0 (got $($uninstallProcess.ExitCode))"
    }
  } else {
    Write-Host '  (no uninstaller found, removing directory manually)' -ForegroundColor Yellow
    Remove-Item $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
  }
} catch {
  Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
  $script:failures.Add($_.Exception.Message)
} finally {
  if (Test-Path $InstallDir) {
    Remove-Item $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if ($script:failures.Count -gt 0) {
  Write-Host "`nSMOKE TEST FAILED ($($script:failures.Count) issue(s))" -ForegroundColor Red
  $script:failures | ForEach-Object { Write-Host " - $_" }
  exit 1
}

Write-Host "`nSMOKE TEST PASSED" -ForegroundColor Green
exit 0
