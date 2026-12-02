<#
.SYNOPSIS
  下载并校验 goose 底座（goose-acp 二进制），放进 vendor/goose/<version>/。

.DESCRIPTION
  底座版本与 sha256 钉在 goose.lock.json；本脚本不提交二进制。
  已存在且校验通过时直接退出（幂等）。

  代理：显式 -Proxy 优先；否则读 Windows 系统代理（IE 设置）。

.EXAMPLE
  ./scripts/fetch-goose.ps1
  ./scripts/fetch-goose.ps1 -Proxy http://127.0.0.1:7890
#>
param(
    [string]$Version = "1.61.1",
    [string]$Sha256 = "b1d4f1085e1dbd1e6b32ff35aa8abb27cd89cfd858e02c171573b2bcf4988ce8",
    [string]$Proxy = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$dir = Join-Path $root "vendor\goose\$Version"
$exe = Join-Path $dir "goose-acp.exe"

if (Test-Path $exe) {
    $actual = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLower()
    if ($actual -ne $Sha256.ToLower()) {
        throw "已存在的 goose-acp $Version sha256 不匹配：期望 $Sha256，实际 $actual（文件可能损坏或被替换，请手动确认后删除重下）"
    }
    "goose-acp $Version 已存在且校验通过：$exe"
    exit 0
}

$url = "https://github.com/aaif-goose/goose/releases/download/v$Version/goose-acp-x86_64-pc-windows-msvc.zip"
$tmp = Join-Path $env:TEMP "goose-acp-$Version.zip"

if (-not $Proxy) {
    $settings = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
    if ($settings.ProxyEnable -eq 1 -and $settings.ProxyServer) {
        $Proxy = if ($settings.ProxyServer -match '^https?://') { $settings.ProxyServer } else { "http://$($settings.ProxyServer)" }
    }
}

$request = @{ Uri = $url; OutFile = $tmp; UseBasicParsing = $true; TimeoutSec = 300 }
if ($Proxy) {
    $request.Proxy = $Proxy
    "使用代理：$Proxy"
}

"下载 $url"
Invoke-WebRequest @request

$actual = (Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower()
if ($actual -ne $Sha256.ToLower()) {
    Remove-Item $tmp -Force
    throw "sha256 不匹配：期望 $Sha256，实际 $actual"
}

New-Item -ItemType Directory -Force -Path $dir | Out-Null
Expand-Archive -Path $tmp -DestinationPath $dir -Force
Remove-Item $tmp -Force

if (-not (Test-Path $exe)) {
    throw "解压后没有找到 goose-acp.exe（$dir）"
}
"goose-acp $Version -> $exe"
