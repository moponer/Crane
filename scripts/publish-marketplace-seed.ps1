<#
.SYNOPSIS
  一键把仓库里的官方市场种子（marketplace/ + 对应 extensions/ 源文件）导入并发布到 Crane Cloud 生产市场。

.DESCRIPTION
  走 ops-mcp 通道：
   1) 按 marketplace/index.json 与各 detail 的 install.files，收集种子文件到临时目录；
   2) 通过 ops-mcp push_files.py 上传到服务器 /www/wwwroot/crane-market-seed；
   3) 上传受版本管理的运行器 seed-import-runtime.mjs 到当前 release 的 app/；
   4) 用 ops-mcp run_command 在服务器上、对生产库执行导入(publish)；
   5) 校验 /api/v1/marketplace/index。

  幂等：已存在的 (id,version) 会跳过；官方种子直接发布。

.PARAMETER OpsMcpDir
  ops-mcp 仓库目录（含 scripts/mcp_call.py、scripts/push_files.py）。默认环境变量 OPS_MCP_DIR，否则同级目录 ../ops-mcp。

.PARAMETER Proxy
  校验用 HTTPS 代理，默认 http://127.0.0.1:7890。

.EXAMPLE
  pwsh scripts/publish-marketplace-seed.ps1
  pwsh scripts/publish-marketplace-seed.ps1 -OpsMcpDir <ops-mcp 仓库目录>
#>
param(
  [string]$OpsMcpDir = $env:OPS_MCP_DIR,
  [string]$Proxy = 'http://127.0.0.1:7890',
  [string]$ServerNode = '/www/server/nodejs/v22.16.0/bin/node',
  [string]$OpsKey = $env:OPS_MCP_KEY,
  [string]$OpsUrl = $env:OPS_MCP_URL,
  [switch]$SkipVerify
)
$ErrorActionPreference = 'Stop'

$repo = Split-Path $PSScriptRoot -Parent
if (-not $OpsMcpDir) { $OpsMcpDir = Join-Path (Split-Path $repo -Parent) 'ops-mcp' }
if (-not (Test-Path (Join-Path $OpsMcpDir 'scripts/mcp_call.py'))) {
  throw "找不到 ops-mcp 客户端：$OpsMcpDir\scripts\mcp_call.py（用 -OpsMcpDir 指定）"
}

# 凭据：优先环境/参数，否则读 ops-mcp 的 .local/ai-connect.live.json
if (-not $OpsKey -or -not $OpsUrl) {
  $credFile = Join-Path $OpsMcpDir '.local/ai-connect.live.json'
  if (-not (Test-Path $credFile)) { throw "缺少 ops 凭据：设置 OPS_MCP_URL/OPS_MCP_KEY 或提供 $credFile" }
  $cred = Get-Content -Raw $credFile | ConvertFrom-Json
  if (-not $OpsUrl) { $OpsUrl = $cred.endpoint }
  if (-not $OpsKey) { $OpsKey = ($cred.configs.mcpServers_json.mcpServers.'ops-mcp'.headers.Authorization -replace '^Bearer\s+', '') }
}
$env:OPS_MCP_URL = $OpsUrl
$env:OPS_MCP_KEY = $OpsKey

$pushPy = Join-Path $OpsMcpDir 'scripts/push_files.py'
$callPy = Join-Path $OpsMcpDir 'scripts/mcp_call.py'
$runner = Join-Path $repo 'crane-cloud/apps/api/scripts/seed-import-runtime.mjs'
if (-not (Test-Path $runner)) { throw "缺少运行器：$runner" }

# 1) 构建种子临时目录
$seed = Join-Path $env:TEMP ('crane-market-seed-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $seed | Out-Null
Write-Host "[seed] 收集到 $seed"
Copy-Item -LiteralPath (Join-Path $repo 'marketplace') -Destination (Join-Path $seed 'marketplace') -Recurse -Force
$index = Get-Content -Raw (Join-Path $repo 'marketplace/index.json') | ConvertFrom-Json
foreach ($item in $index.extensions) {
  $detail = Get-Content -Raw (Join-Path $repo ('marketplace/' + $item.entry)) | ConvertFrom-Json
  foreach ($f in $detail.install.files) {
    $src = Join-Path $repo ('extensions/' + $detail.id + '/' + $f.path)
    $dst = Join-Path $seed ('extensions/' + $detail.id + '/' + $f.path)
    New-Item -ItemType Directory -Path (Split-Path $dst) -Force | Out-Null
    Copy-Item -LiteralPath $src -Destination $dst -Force
  }
}
$fileCount = (Get-ChildItem -LiteralPath $seed -Recurse -File | Measure-Object).Count
Write-Host "[seed] $fileCount 个文件"

try {
  # 2) 上传种子
  Write-Host '[push] 上传种子到 /www/wwwroot/crane-market-seed ...'
  & python $pushPy $seed --dest /www/wwwroot/crane-market-seed | Select-Object -Last 3
  # 3) 上传运行器
  Write-Host '[push] 上传运行器到 current/app ...'
  & python $pushPy $runner --dest /www/wwwroot/crane-cloud/current/app | Select-Object -Last 2

  # 4) 服务器执行导入
  Write-Host '[run] 在服务器执行导入 ...'
  $bash = "CUR=/www/wwwroot/crane-cloud/current/app; cd `$CUR; set -a; . /www/wwwroot/crane-cloud/.env; set +a; SEED_DIR=/www/wwwroot/crane-market-seed $ServerNode seed-import-runtime.mjs 2>&1 | tail -40; rm -f seed-import-runtime.mjs"
  $argsJson = ConvertTo-Json @('-lc', $bash) -Compress
  $toolArgs = ConvertTo-Json @{ command = '/bin/bash'; args_json = $argsJson; timeout_secs = 120 } -Compress
  & python $callPy call run_command $toolArgs
}
finally {
  Remove-Item -LiteralPath $seed -Recurse -Force -ErrorAction SilentlyContinue
}

# 5) 校验
if (-not $SkipVerify) {
  Write-Host '[verify] 拉取 /api/v1/marketplace/index ...'
  try {
    $r = Invoke-WebRequest -Uri 'https://hermix.cssso.com/api/v1/marketplace/index' -Proxy $Proxy -TimeoutSec 20 -UseBasicParsing
    $j = $r.Content | ConvertFrom-Json
    Write-Host ("[verify] version={0} count={1}" -f $j.version, $j.extensions.Count)
    $j.extensions | ForEach-Object { Write-Host ("   - {0}@{1} has_ui={2}" -f $_.id, $_.version, $_.has_ui) }
  }
  catch { Write-Warning "校验失败（不影响已完成的导入）：$($_.Exception.Message)" }
}
Write-Host '[done]'
