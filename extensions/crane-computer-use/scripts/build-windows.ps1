param(
  [string]$Arch = "amd64"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root "src\windows"
$outDir = Join-Path $root "dist\windows"
New-Item -ItemType Directory -Path $outDir -Force | Out-Null
$out = Join-Path $outDir "crane-computer-use.exe"

Push-Location $src
try {
  if ($Arch -ne "amd64" -and $Arch -ne "arm64") { throw "Arch must be amd64 or arm64" }
  $env:GOOS = "windows"
  $env:GOARCH = $Arch
  $env:CGO_ENABLED = "0"
  go build -trimpath -ldflags "-s -w" -o $out .
  if ($LASTEXITCODE -ne 0) { throw "go build failed" }
  Write-Host "built $out ($((Get-Item $out).Length) bytes)"
  $stage = Join-Path $root "..\..\apps\desktop\src\bin"
  if (Test-Path $stage) {
    Copy-Item -LiteralPath $out -Destination (Join-Path $stage "crane-computer-use.exe") -Force
    Write-Host "staged $(Join-Path $stage 'crane-computer-use.exe')"
  }
} finally {
  Pop-Location
}
