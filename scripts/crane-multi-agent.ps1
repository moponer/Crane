#!/usr/bin/env pwsh
<#
.SYNOPSIS
  [TEST/VALIDATION TOOL — NOT A USER-FACING FEATURE]
  Multi-CLI parallel probe. Used only to validate that local CLI agents can be
  driven headlessly in parallel; NOT the way Crane users run multi-agent workflows.
  The supported user path is in-engine: summon delegate + @mention recipes under
  .crane/recipes/ (see reviewer-atomcode.yaml etc.), inside the Crane UI.

  MCO-style parallel fan-out over local CLI agents.

.DESCRIPTION
  Mirrors MCO's mature model, adapted to the local agents we have:
    - Each "invocation" = one (provider, model, prompt) run of a local CLI in headless mode.
    - Providers: atomcode (`-p ... --output-format jsonl`), opencode (`run ... --format json`).
    - Parallel fan-out with wait-all; a failed invocation never discards successful answers.
    - Raw answers are preserved (no semantic inference / no guessing consensus).
    - Permission floor: read-only by default; `-Write` opts into write-capable modes.

  Artifacts (with -TaskId and -ResultMode artifact|both):
    <out>/<task-id>/result.md            summary + per-invocation sections
    <out>/<task-id>/run.json            operational metadata only
    <out>/<task-id>/invocations/<alias>.md   raw answer per invocation
    <out>/<task-id>/invocations/<alias>.json status/usage/exit

.PARAMETER Prompt
  Prompt passed to every invocation.

.PARAMETER Agents
  One or more 'alias=provider[:model]' entries, e.g. -Agents 'a=atomcode','b=opencode'.

.PARAMETER Repo
  Working directory each agent runs in (default: current directory).

.PARAMETER TaskId
  Stable artifact id. Defaults to a timestamp.

.PARAMETER ResultMode
  stdout | artifact | both (default stdout).

.PARAMETER MaxParallel
  Max concurrent invocations (default 5, like GOOSE_MAX_CONCURRENT_SUBAGENTS).

.PARAMETER Write
  Allow write-capable execution (default read-only).

.EXAMPLE
  pwsh scripts/crane-multi-agent.ps1 -Prompt "审查这个仓库的 bug" -Agents 'qwen=atomcode','solo=opencode' -Repo .
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Prompt,
  [Parameter(Mandatory = $true)][string[]]$Agents,  [string]$Repo = '.',
  [string]$TaskId,
  [ValidateSet('stdout','artifact','both')][string]$ResultMode = 'stdout',
  [int]$MaxParallel = 5,
  [int]$TimeoutSec = 300,
  [switch]$NoReadOnlyHint,
  [switch]$Write,
  [string]$OutDir
)

$ErrorActionPreference = 'Stop'
# Load CLI adapter config (MCO-style: detect + argv template + output format).
$script:AdapterConfig = $null
$adapterPath = Join-Path $PSScriptRoot 'cli-agents.json'
if (Test-Path $adapterPath) {
  $script:AdapterConfig = (Get-Content $adapterPath -Raw | ConvertFrom-Json).adapters
}
function Now-Iso { (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
function Clean-Banner([string]$text) {
  if (-not $text) { return '' }
  ($text -split "`r?`n" | Where-Object {
    $_ -notmatch '^Console code pages' -and
    $_ -notmatch '^The TUI will request' -and
    $_ -notmatch '^cmd\.exe /c "chcp'
  }) -join "`n"
}

# ---- resolve binaries (C0 detection, config-driven with hardcoded fallback) ----
function Resolve-Bin([string]$provider) {
  $extra = @()
  if ($script:AdapterConfig -and $script:AdapterConfig.$provider) {
    $a = $script:AdapterConfig.$provider
    $extra = @($a.extra_paths | ForEach-Object { [System.Environment]::ExpandEnvironmentVariables($_) })
    $cmd = Get-Command $a.command -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd -and $cmd.Source) { return [string]$cmd.Source }
  }
  foreach ($c in $extra) {
    if ($c -and (Test-Path $c)) { return (Resolve-Path $c).Path }
  }
  # hardcoded fallback
  $candidates = switch ($provider) {
    'atomcode'  { @('atomcode', (Join-Path $env:LOCALAPPDATA 'AtomCode\atomcode.exe')) }
    'opencode'  { @('opencode', (Join-Path $env:LOCALAPPDATA 'Programs\ai.opencode.desktop\resources\opencode-cli.exe')) }
    'codebuddy' { @('codebuddy') }
    default     { @($provider) }
  }
  foreach ($c in $candidates) {
    $cmd = Get-Command $c -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd -and $cmd.Source) { return [string]$cmd.Source }
    if (Test-Path $c) { return (Resolve-Path $c).Path }
  }
  throw "cannot resolve binary for provider '$provider'"
}

# ---- build argv for a headless invocation ----
function Build-Args([string]$provider, [string]$model, [string]$prompt, [bool]$write) {
  switch ($provider) {
    'atomcode' {
      $a = @('-p', $prompt, '--output-format', 'jsonl', '--ephemeral', '--no-telemetry')
      if ($model) { $a += @('--model', $model) }
      if ($write) { $a += '-y' }
      return $a
    }
    'opencode' {
      $a = @('run', $prompt, '--format', 'json')
      if ($model) { $a += @('-m', $model) }
      if ($write) { $a += '--auto' }
      return $a
    }
    'codebuddy' {
      $a = @('-p', $prompt, '--output-format', 'json')
      if ($model) { $a += @('--model', $model) }
      $a += @('--permission-mode', $(if ($write) { 'bypassPermissions' } else { 'plan' }))
      return $a
    }
    default { throw "no argv template for provider '$provider'" }
  }
}

# ---- parse provider output into { text, usage } ----
function Parse-Output([string]$provider, [string]$raw) {
  $clean = Clean-Banner $raw
  $text = ''
  $usage = @{}
  $lines = $clean -split "`r?`n" | Where-Object { $_.Trim().StartsWith('{') }
  foreach ($ln in $lines) {
    try { $evt = $ln | ConvertFrom-Json } catch { continue }
    switch ($provider) {
      'atomcode' {
        if ($evt.type -eq 'message.delta') { $text += [string]$evt.text }
        elseif ($evt.type -eq 'usage') { $usage = @{ prompt_tokens=$evt.prompt_tokens; completion_tokens=$evt.completion_tokens } }
      }
      'opencode' {
        if ($evt.type -eq 'text' -and $evt.part -and $evt.part.text) { $text += [string]$evt.part.text }
        elseif ($evt.type -eq 'step_finish' -and $evt.part -and $evt.part.tokens) { $usage = @{ prompt_tokens=$evt.part.tokens.input; completion_tokens=$evt.part.tokens.output } }
      }
      'codebuddy' {
        if ($evt.result) { $text = [string]$evt.result }
        elseif ($evt.text) { $text += [string]$evt.text }
      }
    }
  }
  if (-not $text) {
    # fallback: if output isn't recognized jsonl, keep the cleaned body
    $text = ($clean.Trim())
  }
  return @{ text = $text.Trim(); usage = $usage }
}

function Run-One([string]$alias, [string]$provider, [string]$model, [string]$bin, [string[]]$argv, [string]$repo) {
  $start = Get-Date
  $tmpOut = [System.IO.Path]::GetTempFileName()
  $tmpErr = [System.IO.Path]::GetTempFileName()
  try {
    $p = Start-Process -FilePath $bin -ArgumentList $argv -WorkingDirectory $repo `
      -NoNewWindow -PassThru -RedirectStandardOutput $tmpOut -RedirectStandardError $tmpErr
    $p.WaitForExit()
    $stdout = Get-Content $tmpOut -Raw -ErrorAction SilentlyContinue
    $stderr = Get-Content $tmpErr -Raw -ErrorAction SilentlyContinue
    $parsed = Parse-Output $provider $stdout
    $status = if ($p.ExitCode -eq 0 -and $parsed.text) { 'success' }
      elseif ($parsed.text) { 'partial' } else { 'failed' }
    return [ordered]@{
      alias = $alias; provider = $provider; model = $model
      status = $status; exit_code = $p.ExitCode
      text = $parsed.text; usage = $parsed.usage
      stderr = (Clean-Banner $stderr).Trim()
      duration_ms = [int]((Get-Date) - $start).TotalMilliseconds
    }
  } finally {
    Remove-Item $tmpOut, $tmpErr -Force -ErrorAction SilentlyContinue
  }
}

# ======== main ========
if (-not $TaskId) { $TaskId = 'task-' + (Get-Date).ToString('yyyyMMdd-HHmmss') }
if (-not $OutDir) { $OutDir = Join-Path (Get-Location) 'multi-agent-runs' }
$repoPath = (Resolve-Path $Repo).Path

# parse agents (accept an array, or one comma/semicolon-separated string)
$flatSpecs = @()
foreach ($a in $Agents) { $flatSpecs += ($a -split '[,;]') }
$flatSpecs = $flatSpecs | Where-Object { $_.Trim() }
$invocations = @()
foreach ($spec in $flatSpecs) {
  $alias, $rest = $spec -split '=', 2
  if (-not $rest) { $rest = $alias; $alias = $rest }
  $provider, $model = $rest -split ':', 2
  $invocations += [pscustomobject]@{ alias = $alias.Trim(); provider = $provider.Trim(); model = $model }
}

# Read-only guardrail is applied per-invocation inside the runspace (see _prompt below),
# so providers that mis-handle it (e.g. codebuddy, via config skip_readonly_hint) can opt out.

Write-Host "[crane] task=$TaskId repo=$repoPath mode=$(if($Write){'write'}else{'read_only'}) parallel=$MaxParallel timeout=${TimeoutSec}s"
foreach ($inv in $invocations) {
  $inv | Add-Member -NotePropertyName bin -NotePropertyValue (Resolve-Bin $inv.provider) -Force
  $modelShown = if ($inv.model) { $inv.model } else { '(default)' }
  Write-Host ("[crane] agent {0,-10} provider={1,-9} model={2}" -f $inv.alias, $inv.provider, $modelShown)
}

# parallel fan-out via PowerShell runspace pool (ForEach-Object -Parallel)
$scriptPath = $PSCommandPath
$writeFlag = [bool]$Write
$timeoutSec = [int]$TimeoutSec
# Providers whose config sets skip_readonly_hint=true should not get the prompt guardrail.
$skipHintProviders = @()
if ($script:AdapterConfig) {
  foreach ($pn in $script:AdapterConfig.PSObject.Properties.Name) {
    $ad = $script:AdapterConfig.$pn
    if ($ad.PSObject.Properties['skip_readonly_hint'] -and $ad.skip_readonly_hint) { $skipHintProviders += $pn }
  }
}
$runResults = $invocations | ForEach-Object -Parallel {
  $inv = $_
  # Re-declare the minimal helpers inside the runspace (functions are not shared across runspaces).
  function _clean([string]$t){ if(-not $t){return ''}; ($t -split "`r?`n" | Where-Object { $_ -notmatch '^Console code pages' -and $_ -notmatch '^The TUI will request' -and $_ -notmatch '^cmd\.exe /c "chcp' }) -join "`n" }
  function _args([string]$provider,[string]$model,[string]$prompt,[bool]$write){
    switch($provider){
      'atomcode' { $a=@('-p',$prompt,'--output-format','jsonl','--ephemeral','--no-telemetry'); if($model){$a+=@('--model',$model)}; if($write){$a+='-y'}; return ,$a }
      'opencode' { $a=@('run',$prompt,'--format','json'); if($model){$a+=@('-m',$model)}; if($write){$a+='--auto'}; return ,$a }
      'codebuddy' { $a=@('-p',$prompt,'--output-format','json'); if($model){$a+=@('--model',$model)}; $a+=@('--permission-mode',$(if($write){'bypassPermissions'}else{'plan'})); return ,$a }
      default { throw "no argv template for provider '$provider'" }
    }
  }
  function _prompt([string]$provider,[string]$base,[bool]$write,[bool]$noHint,[string[]]$skipList){
    if($write -or $noHint -or ($skipList -contains $provider)){ return $base }
    return @(
      "IMPORTANT: This is a READ-ONLY task. Do not modify, create, or delete any files;",
      "do not run commands that change state. Only inspect and report.",
      "",
      "Task: $base"
    ) -join "`n"
  }
  function _textFromObj($obj,[string]$provider){
    $t=''; $u=@{}
    if($obj.type -eq 'result' -and $obj.result){
      # Final answer: prefer this and stop (codebuddy repeats it in message/output_text too).
      $t=[string]$obj.result
    }
    elseif($obj.type -eq 'message' -and $obj.role -eq 'assistant' -and $provider -ne 'codebuddy'){
      foreach($c in @($obj.content)){ if($c.type -eq 'output_text' -and $c.text){$t+=[string]$c.text} }
    }
    if($obj.type -eq 'result' -and $obj.usage){$u=@{prompt_tokens=$obj.usage.input_tokens;completion_tokens=$obj.usage.output_tokens}}
    return @{text=$t;usage=$u}
  }
  function _parse([string]$provider,[string]$raw){
    $clean=_clean $raw; $text=''; $usage=@{}; $errorMsg=''
    # Some providers (codebuddy) emit ONE pretty-printed JSON document/array spanning
    # multiple lines; others emit JSONL (one object per line). Try whole-document first.
    if($clean -match '(?s)^\s*[\[{]'){
      try{
        $doc = $clean | ConvertFrom-Json
        foreach($obj in @($doc)){
          if($obj.type -eq 'error'){
            $em=$obj.error; if($em -and $em.message){$errorMsg=[string]$em.message}else{$errorMsg='provider error'}; continue
          }
          $r=_textFromObj $obj $provider
          if($r.text){$text+=$r.text}
          if($r.usage.Count -gt 0){$usage=$r.usage}
        }
        if($text -or $errorMsg){ return @{text=$text.Trim();usage=$usage;error=$errorMsg} }
      }catch{}
    }
    foreach($ln in ($clean -split "`r?`n")){
      if(-not $ln.Trim().StartsWith('{')){continue}
      try{$evt=$ln|ConvertFrom-Json}catch{continue}
      if($evt.type -eq 'error'){
        # structured provider error: capture the message, never treat the raw HTML body as an answer
        $em = $evt.error
        if($em -and $em.message){$errorMsg=[string]$em.message}
        elseif($em){$errorMsg=($em|ConvertTo-Json -Compress)}
        else{$errorMsg='provider error'}
        continue
      }
      if($provider -eq 'atomcode'){
        if($evt.type -eq 'message.delta'){$text+=[string]$evt.text}
        elseif($evt.type -eq 'usage'){$usage=@{prompt_tokens=$evt.prompt_tokens;completion_tokens=$evt.completion_tokens}}
        elseif($evt.type -eq 'turn.completed' -and $evt.exit_code -ne 0 -and -not $errorMsg){$errorMsg="atomcode exit_code=$($evt.exit_code)"}
      } elseif($provider -eq 'opencode'){
        # opencode --format json emits an event stream; the answer is in part.text of type=='text'
        if($evt.type -eq 'text' -and $evt.part -and $evt.part.text){$text+=[string]$evt.part.text}
        elseif($evt.type -eq 'step_finish' -and $evt.part -and $evt.part.tokens){$usage=@{prompt_tokens=$evt.part.tokens.input;completion_tokens=$evt.part.tokens.output}}
      } elseif($provider -eq 'codebuddy'){
        # codebuddy -p --output-format json: one final result object
        if($evt.result){$text=[string]$evt.result}
        elseif($evt.text){$text+=[string]$evt.text}
        elseif($evt.content){$text+=[string]$evt.content}
      }
    }
    # Only fall back to the raw body when there is no structured JSON at all (plain-text provider).
    if(-not $text -and -not $errorMsg -and $clean -notmatch '"jsonrpc"|"type"\s*:'){$text=$clean.Trim()}
    return @{text=$text.Trim();usage=$usage;error=$errorMsg}
  }
  $start=Get-Date
  try{
    $prompt = _prompt $inv.provider $using:Prompt $using:writeFlag $using:NoReadOnlyHint $using:skipHintProviders
    $a=_args $inv.provider $inv.model $prompt $using:writeFlag
    # Build a properly-quoted command line: each arg wrapped in "..." with inner quotes escaped.
    $quoted = ($a | ForEach-Object { '"' + ([string]$_ -replace '"','\"') + '"' }) -join ' '
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $inv.bin
    $psi.Arguments = $quoted
    $psi.WorkingDirectory = $using:repoPath
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $proc = [System.Diagnostics.Process]::Start($psi)
    # async drain to avoid pipe deadlock; enforce per-invocation wall-clock timeout
    $soTask = $proc.StandardOutput.ReadToEndAsync()
    $seTask = $proc.StandardError.ReadToEndAsync()
    $timeoutMs = [int]($using:timeoutSec * 1000)
    $finished = $proc.WaitForExit($timeoutMs)
    if (-not $finished) {
      try { $proc.Kill($true) } catch {}
      $so = $soTask.GetAwaiter().GetResult(); $se = $seTask.GetAwaiter().GetResult()
      return [pscustomobject][ordered]@{alias=$inv.alias;provider=$inv.provider;model=$inv.model;status='timeout';exit_code=-1;text='';usage=@{};stderr=("timed out after ${using:timeoutSec}s");duration_ms=[int]((Get-Date)-$start).TotalMilliseconds}
    }
    $so = $soTask.GetAwaiter().GetResult(); $se = $seTask.GetAwaiter().GetResult()
    $parsed=_parse $inv.provider $so
    $errText = if($parsed.error){[string]$parsed.error}else{''}
    $status= if($errText){'failed'} elseif($proc.ExitCode -eq 0 -and $parsed.text){'success'} elseif($parsed.text){'partial'} else {'failed'}
    [pscustomobject][ordered]@{alias=$inv.alias;provider=$inv.provider;model=$inv.model;status=$status;exit_code=$proc.ExitCode;text=$parsed.text;usage=$parsed.usage;error=$errText;stderr=(_clean $se).Trim();duration_ms=[int]((Get-Date)-$start).TotalMilliseconds}
  } catch {
    [pscustomobject][ordered]@{alias=$inv.alias;provider=$inv.provider;model=$inv.model;status='failed';exit_code=-1;text='';usage=@{};stderr=$_.Exception.Message;duration_ms=0}
  }
} -ThrottleLimit ([Math]::Max(1, $MaxParallel))

$results = @($runResults)
$ordered = $invocations | ForEach-Object { $al = $_.alias; $results | Where-Object { $_.alias -eq $al } | Select-Object -First 1 }
$successCount = ($ordered | Where-Object { $_.status -eq 'success' }).Count
$taskStatus = if ($successCount -eq $ordered.Count) { 'complete' } elseif ($successCount -gt 0) { 'partial' } else { 'failed' }
$exitCode = @{ complete = 0; partial = 1; failed = 2 }[$taskStatus]

# output
if ($ResultMode -in @('artifact','both')) {
  $taskDir = Join-Path $OutDir $TaskId
  $invDir = Join-Path $taskDir 'invocations'
  New-Item -ItemType Directory -Path $invDir -Force | Out-Null
  $md = New-Object System.Text.StringBuilder
  [void]$md.AppendLine("# Multi-agent run: $TaskId")
  [void]$md.AppendLine("")
  [void]$md.AppendLine("- repo: ``$repoPath``")
  [void]$md.AppendLine("- prompt: $Prompt")
  [void]$md.AppendLine("- status: **$taskStatus**")
  [void]$md.AppendLine("")
  foreach ($r in $ordered) {
    $file = ($r.alias -replace '[^\w\-]','_')
    Set-Content -Path (Join-Path $invDir "$file.md") -Value $r.text -Encoding utf8
    ($r | ConvertTo-Json -Depth 6) | Set-Content -Path (Join-Path $invDir "$file.json") -Encoding utf8
    [void]$md.AppendLine("## $($r.alias)  ($($r.provider)$(if($r.model){':'.$r.model}))")
    [void]$md.AppendLine("")
    [void]$md.AppendLine("- status: $($r.status)  exit: $($r.exit_code)  duration: $($r.duration_ms)ms")
    [void]$md.AppendLine("")
    [void]$md.AppendLine($r.text)
    [void]$md.AppendLine("")
  }
  Set-Content -Path (Join-Path $taskDir 'result.md') -Value $md.ToString() -Encoding utf8
  $runMeta = [ordered]@{
    task_id=$TaskId; status=$taskStatus; exit_code=$exitCode; repo=$repoPath; prompt=$Prompt
    created=(Now-Iso); result_mode=$ResultMode; write=[bool]$Write
    invocations = @($ordered | ForEach-Object { [ordered]@{ alias=$_.alias; provider=$_.provider; model=$_.model; status=$_.status; exit_code=$_.exit_code; usage=$_.usage; duration_ms=$_.duration_ms } })
  }
  ($runMeta | ConvertTo-Json -Depth 8) | Set-Content -Path (Join-Path $taskDir 'run.json') -Encoding utf8
  Write-Host "[crane] artifacts: $taskDir"
}

if ($ResultMode -in @('stdout','both')) {
  foreach ($r in $ordered) {
    $modelSuffix = if ($r.model) { ":$($r.model)" } else { '' }
    Write-Host ""
    Write-Host ("===== {0} ({1}{2}) status={3} =====" -f $r.alias, $r.provider, $modelSuffix, $r.status)
    Write-Host $r.text
  }
}

Write-Host ""
Write-Host "[crane] task status: $taskStatus (exit $exitCode)"
exit $exitCode
