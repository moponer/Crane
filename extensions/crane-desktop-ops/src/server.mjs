#!/usr/bin/env node
/**
 * Crane Desktop Ops - MCP stdio server for Windows desktop automation.
 *
 * All tools shell out to Windows PowerShell 5.1 (built into every Windows 10/11),
 * so there are zero native build dependencies. Each invocation spawns a fresh
 * powershell.exe process - stateless; every script must Add-Type what it needs.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';

const execFileAsync = promisify(execFile);

const PS = 'powershell.exe';
const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];

/**
 * Encode a PS script as Base64 UTF-16LE for -EncodedCommand.
 * Bypasses console codepage (GBK) mangling of non-ASCII (Chinese window titles).
 */
function encodePS(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

const PS_PRELUDE = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
$ErrorActionPreference = 'Stop';
`;

/** Decode GBK bytes (PowerShell error stream) to a JS string. */
const gbkDecoder = new TextDecoder('gbk');
function decodeGbk(buf) {
  if (!buf) return '';
  return gbkDecoder.decode(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
}

/** Decode PowerShell CLIXML stderr (encoded error records) into plain text. */
function decodeStderr(stderr) {
  const lines = (stderr || '').split(/\r?\n/).filter((l) => l.trim() !== '#< CLIXML');
  let rest = lines.join('\n').trim();
  if (rest.startsWith('<Objs')) {
    rest = [...rest.matchAll(/<S S="Error">(.*?)<\/S>/gs)]
      .map((m) => m[1]
        .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'))
      .join('\n').trim();
  }
  return rest;
}

/** Run a PowerShell script via -EncodedCommand; returns { stdout, stderr } strictly separated.
 *  Throws if stderr is non-empty; stdout must contain only the final ConvertTo-Json output. */
async function runPS(script, timeoutMs = 30000) {
  const full = PS_PRELUDE + '\n' + script;
  try {
    const { stdout, stderr } = await execFileAsync(
      PS,
      [...PS_ARGS, '-EncodedCommand', encodePS(full)],
      { encoding: 'buffer', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true }
    );
    const err = decodeStderr(decodeGbk(stderr));
    if (err) {
      throw new Error(`PowerShell error: ${err.slice(0, 500)}`);
    }
    return { stdout: Buffer.from(stdout).toString('utf8') };
  } catch (e) {
    // execFile rejects on non-zero exit; recover the real PS error from error.stdout/stderr.
    const rawErr = decodeGbk(e.stderr);
    const rawOut = e.stdout ? Buffer.from(e.stdout).toString('utf8') : '';
    const err = decodeStderr(rawErr) || rawOut.trim() || e.message;
    throw new Error(`PowerShell error (code=${e.code ?? '?'}): ${String(err).slice(0, 500)}`);
  }
}

function jsonOut(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

// Shared C# helper: window enumeration + activation primitives.
// Inlined into every script that needs it because each PS process is fresh.
const WIN_HELPERS = `
Add-Type '
using System;
using System.Text;
using System.Runtime.InteropServices;
public class CraneWin {
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr lp);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lp);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public struct RECT { public int Left, Top, Right, Bottom; }
  static IntPtr s_found = IntPtr.Zero;
  static string s_needle = "";
  static bool Cb(IntPtr h, IntPtr lp) {
    if (!IsWindowVisible(h) || GetWindowTextLength(h) == 0) return true;
    var sb = new StringBuilder(512);
    GetWindowText(h, sb, 512);
    if (sb.ToString().IndexOf(s_needle, StringComparison.OrdinalIgnoreCase) >= 0) { s_found = h; return false; }
    return true;
  }
  public static IntPtr FindByTitle(string needle) {
    s_found = IntPtr.Zero; s_needle = needle;
    EnumWindows(Cb, IntPtr.Zero);
    return s_found;
  }
}';
`;

// Superset helper used by the v0.3 tools: window enumeration + placement + input
// + PrintWindow. Kept separate from WIN_HELPERS so the older tools stay untouched.
const SYS_HELPERS = `
Add-Type '
using System;
using System.Text;
using System.Runtime.InteropServices;
public class CraneSys {
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr lp);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct WINDOWPLACEMENT {
    public int length, flags, showCmd;
    public POINT minPosition, maxPosition;
    public RECT normalPosition;
  }
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lp);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

  public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  public static string ClassName(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
  public static int Pid(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return (int)pid; }
  public static string ProcessName(IntPtr h) {
    try { return System.Diagnostics.Process.GetProcessById(Pid(h)).ProcessName; } catch { return ""; }
  }
  public static string ProcessPath(IntPtr h) {
    try { return System.Diagnostics.Process.GetProcessById(Pid(h)).MainModule.FileName; } catch { return ""; }
  }
  public static string RectOf(IntPtr h) {
    RECT r; if (!GetWindowRect(h, out r)) return "";
    return r.Left + "," + r.Top + " " + (r.Right - r.Left) + "x" + (r.Bottom - r.Top);
  }
  public static string NormalRect(IntPtr h) {
    var p = new WINDOWPLACEMENT();
    p.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
    if (!GetWindowPlacement(h, ref p)) return "";
    var r = p.normalPosition;
    return r.Left + "," + r.Top + " " + (r.Right - r.Left) + "x" + (r.Bottom - r.Top);
  }
}';
`;

// Shared PowerShell helpers: enumerate windows (optionally filtered) and resolve
// an hwnd-or-title argument into a handle. Values cross into the delegate through
// $script: scope because a scriptblock delegate does not close over locals.
const PS_WIN_QUERY = `
function Get-CraneWindows([string]$needle, [bool]$onlyVisible) {
  $script:craneNeedle2 = $needle;
  $script:craneVisible2 = $onlyVisible;
  $res = New-Object System.Collections.ArrayList;
  $cb = [CraneSys+EnumWindowsProc]{ param($h, $lp)
    if ([CraneSys]::GetWindowTextLength($h) -eq 0) { return $true }
    if ($script:craneVisible2 -and -not [CraneSys]::IsWindowVisible($h)) { return $true }
    $t = [CraneSys]::Title($h);
    if ($script:craneNeedle2 -ne '') {
      $p = [CraneSys]::ProcessName($h);
      if ($t.IndexOf($script:craneNeedle2, [StringComparison]::OrdinalIgnoreCase) -lt 0 -and $p.IndexOf($script:craneNeedle2, [StringComparison]::OrdinalIgnoreCase) -lt 0) { return $true }
    }
    [void]$res.Add($h);
    return $true
  };
  [CraneSys]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null;
  return $res
}
function Resolve-CraneTarget([string]$hwnd, [string]$title) {
  if ($hwnd -ne '') { return [IntPtr][long]$hwnd }
  if ($title -eq '') { return [IntPtr]::Zero }
  $hits = Get-CraneWindows $title $false;
  if ($hits.Count -eq 0) { return [IntPtr]::Zero }
  return $hits[0]
}
`;

const server = new McpServer({
  name: 'crane-desktop-ops',
  version: '0.3.0',
});

// ---------------------------------------------------------------------------
// Tool 1: list_windows
// ---------------------------------------------------------------------------
server.tool(
  'list_windows',
  'List top-level windows with title, process, class, rect and state. Minimized windows keep their off-screen rect; normal_rect reports the restored bounds.',
  {
    filter: z.string().optional().describe('Case-insensitive match against window title or process name'),
    include_minimized: z.boolean().default(true).describe('Include minimized windows (default true)'),
    limit: z.number().int().min(1).max(1000).default(200).describe('Max windows to return'),
  },
  async ({ filter, include_minimized, limit }) => {
    const script = `
${SYS_HELPERS}
${PS_WIN_QUERY}
$script:craneNeedle = '${(filter || '').replace(/'/g, "''")}';
$script:craneIncludeMin = $${include_minimized ? 'true' : 'false'};
$fg = [CraneSys]::GetForegroundWindow();
$wins = New-Object System.Collections.ArrayList;
$cb = [CraneSys+EnumWindowsProc]{ param($h, $lp)
  if (-not [CraneSys]::IsWindowVisible($h)) { return $true }
  $t = [CraneSys]::Title($h);
  if ($t.Length -eq 0) { return $true }
  $proc = [CraneSys]::ProcessName($h);
  $min = [CraneSys]::IsIconic($h);
  if (-not $script:craneIncludeMin -and $min) { return $true }
  if ($script:craneNeedle -ne '' -and $t.IndexOf($script:craneNeedle, [StringComparison]::OrdinalIgnoreCase) -lt 0 -and $proc.IndexOf($script:craneNeedle, [StringComparison]::OrdinalIgnoreCase) -lt 0) { return $true }
  [void]$wins.Add([ordered]@{
    hwnd = [int]$h; pid = [CraneSys]::Pid($h); process = $proc; title = $t; class = [CraneSys]::ClassName($h);
    rect = [CraneSys]::RectOf($h);
    normal_rect = if ($min) { [CraneSys]::NormalRect($h) } else { [CraneSys]::RectOf($h) };
    minimized = $min; maximized = [CraneSys]::IsZoomed($h);
    foreground = ($h -eq $fg);
  });
  return $true;
};
[CraneSys]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null;
@($wins.ToArray()) | Select-Object -First ${limit} | ConvertTo-Json -Compress;
`;
    const { stdout: out } = await runPS(script);
    let data;
    try {
      data = JSON.parse(out.trim() || '[]');
      if (!Array.isArray(data)) data = [data];
    } catch {
      data = [];
    }
    const minimized = data.filter((w) => w && w.minimized).length;
    return jsonOut({ ok: true, count: data.length, minimized, windows: data });
  }
);

// ---------------------------------------------------------------------------
// Tool 2: screenshot
// ---------------------------------------------------------------------------
server.tool(
  'screenshot',
  'Capture the screen (or a region) to a PNG file. Returns the saved file path.',
  {
    x: z.number().int().optional().describe('Region left (default full screen)'),
    y: z.number().int().optional().describe('Region top'),
    width: z.number().int().optional().describe('Region width'),
    height: z.number().int().optional().describe('Region height'),
    output: z.string().optional().describe('Output PNG path (default: temp file)'),
  },
  async ({ x, y, width, height, output }) => {
    const path = (output || os.tmpdir() + '/crane-shot-' + Date.now() + '.png').replace(/\\/g, '/');
    const rx = x ?? 0, ry = y ?? 0;
    const script = `
Add-Type -AssemblyName System.Windows.Forms;
Add-Type -AssemblyName System.Drawing;
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;
$rw = ${width ?? 'null'}; $rh = ${height ?? 'null'};
if ($null -eq $rw -or $null -eq $rh) { $rx = 0; $ry = 0; $rw = $bounds.Width; $rh = $bounds.Height; }
$bmp = New-Object System.Drawing.Bitmap $rw, $rh;
$g = [System.Drawing.Graphics]::FromImage($bmp);
$g.CopyFromScreen(${rx}, ${ry}, 0, 0, (New-Object System.Drawing.Size($rw, $rh)));
$g.Dispose();
$bmp.Save('${path}', [System.Drawing.Imaging.ImageFormat]::Png);
$bmp.Dispose();
Write-Output '${path}';
`;
    const { stdout } = await runPS(script);
    return jsonOut({ ok: true, saved_to: stdout.trim() });
  }
);

// ---------------------------------------------------------------------------
// Tool 3: click_mouse
// ---------------------------------------------------------------------------
server.tool(
  'click_mouse',
  'Move the mouse cursor to (x, y) and click. Supports left/right/double clicks.',
  {
    x: z.number().int().describe('Screen X coordinate'),
    y: z.number().int().describe('Screen Y coordinate'),
    button: z.enum(['left', 'right']).default('left'),
    double: z.boolean().default(false),
  },
  async ({ x, y, button, double }) => {
    const script = `
Add-Type '
using System;
using System.Runtime.InteropServices;
public class CraneMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint data, UIntPtr extra);
}';
[CraneMouse]::SetCursorPos(${x}, ${y}) | Out-Null;
Start-Sleep -Milliseconds 80;
$left = $${button === 'left' ? 'true' : 'false'};
if ($left) {
  [CraneMouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero);
  [CraneMouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero);
  if ($${double ? 'true' : 'false'}) {
    Start-Sleep -Milliseconds 60;
    [CraneMouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero);
    [CraneMouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero);
  }
} else {
  [CraneMouse]::mouse_event(8, 0, 0, 0, [UIntPtr]::Zero);
  [CraneMouse]::mouse_event(16, 0, 0, 0, [UIntPtr]::Zero);
}
Write-Output 'clicked';
`;
    await runPS(script);
    return jsonOut({ ok: true, x, y, button, double });
  }
);

// ---------------------------------------------------------------------------
// Tool 4: type_text
// ---------------------------------------------------------------------------
server.tool(
  'type_text',
  'Type a string into the currently focused window/control via SendKeys. Literal text is auto-escaped; use {ENTER}/{TAB}/^c style tokens for special keys.',
  {
    text: z.string().describe('Text to type'),
  },
  async ({ text }) => {
    const escaped = text.replace(/([+^%~(){}[\]])/g, '{$1}').replace(/'/g, "''");
    const script = `
Add-Type -AssemblyName System.Windows.Forms;
[System.Windows.Forms.SendKeys]::SendWait('${escaped}');
Write-Output 'typed';
`;
    await runPS(script);
    return jsonOut({ ok: true, typed_length: text.length });
  }
);

// ---------------------------------------------------------------------------
// Tool 5: press_key
// ---------------------------------------------------------------------------
server.tool(
  'press_key',
  'Send a key or chord to the focused window (SendKeys syntax: {ENTER}, ^a, %{F4}, +{TAB}).',
  {
    key: z.string().describe('Key in SendKeys syntax'),
  },
  async ({ key }) => {
    const script = `
Add-Type -AssemblyName System.Windows.Forms;
[System.Windows.Forms.SendKeys]::SendWait('${key.replace(/'/g, "''")}');
Write-Output 'pressed';
`;
    await runPS(script);
    return jsonOut({ ok: true, key });
  }
);

// ---------------------------------------------------------------------------
// Tool 6: launch_app
// ---------------------------------------------------------------------------
server.tool(
  'launch_app',
  'Launch an application by executable name, path, or shell URI (e.g. "notepad", "ms-settings:").',
  {
    target: z.string().describe('Executable, command line, or URI to launch'),
    arguments: z.array(z.string()).optional().describe('Arguments for the executable'),
  },
  async ({ target, arguments: args }) => {
    const argStr = (args || []).map((a) => `'${a.replace(/'/g, "''")}'`).join(', ');
    const script = `
$p = Start-Process -FilePath '${target.replace(/'/g, "''")}' ${argStr ? `-ArgumentList @(${argStr})` : ''} -PassThru;
Write-Output $p.Id;
`;
    const { stdout: pid } = await runPS(script);
    return jsonOut({ ok: true, pid: pid ? Number(pid) : null, target });
  }
);

// ---------------------------------------------------------------------------
// Tool 7: activate_window
// ---------------------------------------------------------------------------
server.tool(
  'activate_window',
  'Bring a window to the foreground and focus it. Falls back to the Alt-tap trick when the foreground lock blocks activation.',
  {
    hwnd: z.string().optional().describe('Window handle as decimal string (from list_windows)'),
    title: z.string().optional().describe('Case-insensitive title substring; first match wins'),
  },
  async ({ hwnd, title }) => {
    if (!hwnd && !title) throw new Error('provide hwnd or title');
    const hwndLine = hwnd
      ? `$target = [IntPtr][long]${hwnd};`
      : `$target = [CraneWin]::FindByTitle('${(title || '').replace(/'/g, "''")}')`;
    const script = `
${WIN_HELPERS}
${hwndLine}
if ($target -eq [IntPtr]::Zero) { Write-Output 'NOT_FOUND'; exit 0 }
if ([CraneWin]::IsIconic($target)) { [CraneWin]::ShowWindow($target, 9) | Out-Null }
$ok = [CraneWin]::SetForegroundWindow($target);
if (-not $ok) {
  [CraneWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero);
  [CraneWin]::SetForegroundWindow($target) | Out-Null;
  [CraneWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero);
  $ok = ([CraneWin]::GetForegroundWindow() -eq $target);
}
$sb = New-Object System.Text.StringBuilder 512;
[CraneWin]::GetWindowText($target, $sb, 512) | Out-Null;
@{ ok = [bool]$ok; hwnd = [int]$target; title = $sb.ToString() } | ConvertTo-Json -Compress;
`;
    const { stdout: out } = await runPS(script);
    if (out.trim() === 'NOT_FOUND') return jsonOut({ ok: false, error: 'window not found' });
    return jsonOut(JSON.parse(out.trim()));
  }
);

// ---------------------------------------------------------------------------
// Tool 8: wait_for_window
// ---------------------------------------------------------------------------
server.tool(
  'wait_for_window',
  'Poll until a window whose title contains the given text appears (or timeout). Returns its hwnd.',
  {
    title: z.string().describe('Case-insensitive title substring to wait for'),
    timeout_secs: z.number().int().min(1).max(120).default(15).describe('Seconds to wait before giving up'),
  },
  async ({ title, timeout_secs }) => {
    const script = `
${WIN_HELPERS}
$deadline = (Get-Date).AddSeconds(${timeout_secs});
do {
  $h = [CraneWin]::FindByTitle('${title.replace(/'/g, "''")}');
  if ($h -ne [IntPtr]::Zero) { Write-Output ([int]$h); exit 0 }
  Start-Sleep -Milliseconds 400;
} while ((Get-Date) -lt $deadline);
Write-Output 'NOT_FOUND';
`;
    const { stdout: out } = await runPS(script, timeout_secs * 1000 + 8000);
    if (out.trim() === 'NOT_FOUND') return jsonOut({ ok: false, error: `window not found within ${timeout_secs}s` });
    return jsonOut({ ok: true, hwnd: out.trim() });
  }
);

// ---------------------------------------------------------------------------
// Tool 9: read_window_controls
// ---------------------------------------------------------------------------
server.tool(
  'read_window_controls',
  'Read the UI Automation control tree of a window (type, name, rect, enabled, depth). Match by hwnd or title.',
  {
    hwnd: z.string().optional().describe('Window handle as decimal string (from list_windows)'),
    title: z.string().optional().describe('Case-insensitive title substring; first match wins'),
    max_depth: z.number().int().min(1).max(8).default(4).describe('Max tree depth to walk'),
    max_elements: z.number().int().min(1).max(500).default(120).describe('Max controls to return'),
  },
  async ({ hwnd, title, max_depth, max_elements }) => {
    if (!hwnd && !title) throw new Error('provide hwnd or title');
    const hwndLine = hwnd
      ? `$target = [IntPtr][long]${hwnd};`
      : `$target = [CraneWin]::FindByTitle('${(title || '').replace(/'/g, "''")}')`;
    const script = `
${WIN_HELPERS}
Add-Type -AssemblyName UIAutomationClient;
Add-Type -AssemblyName UIAutomationTypes;
${hwndLine}
if ($target -eq [IntPtr]::Zero) { Write-Output 'NOT_FOUND'; exit 0 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($target);
if ($null -eq $root) { Write-Output 'NOT_FOUND'; exit 0 }
$script:count = 0;
function Walk($el, $d) {
  if ($d -gt ${max_depth} -or $script:count -ge ${max_elements}) { return }
  $kids = $el.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition);
  foreach ($ch in $kids) {
    if ($script:count -ge ${max_elements}) { return }
    try {
      $r = $ch.Current.BoundingRectangle;
      $name = $ch.Current.Name; $type = $ch.Current.LocalizedControlType;
      if ([string]::IsNullOrEmpty($name) -and [string]::IsNullOrEmpty($type)) { Walk $ch ($d); continue }
      [ordered]@{
        type = $type; name = $name; depth = $d; enabled = $ch.Current.IsEnabled;
        rect = "$([int]$r.X),$([int]$r.Y) $([int]$r.Width)x$([int]$r.Height)";
      } | ConvertTo-Json -Compress;
      $script:count++;
      Walk $ch ($d + 1);
    } catch { continue }
  }
}
Walk $root 1;
`;
    const { stdout } = await runPS(script, 45000);
    const out = stdout.trim();
    if (out === 'NOT_FOUND') return jsonOut({ ok: false, error: 'window not found' });
    const controls = out.split('\n').map((l) => { try { return JSON.parse(l.trim()); } catch { return null; } }).filter(Boolean);
    return jsonOut({ ok: true, hwnd: hwnd || null, count: controls.length, controls });
  }
);

// ---------------------------------------------------------------------------
// Tool 10: find_window
// ---------------------------------------------------------------------------
server.tool(
  'find_window',
  'Search top-level windows by title or process substring without changing focus. Returns candidates with hwnd, pid, class, rect and state.',
  {
    query: z.string().min(1).describe('Case-insensitive window title or process name substring'),
    limit: z.number().int().min(1).max(50).default(10).describe('Max candidates to return'),
  },
  async ({ query, limit }) => {
    const script = `
${SYS_HELPERS}
${PS_WIN_QUERY}
$fg = [CraneSys]::GetForegroundWindow();
$hits = Get-CraneWindows '${query.replace(/'/g, "''")}' $false;
$out = @();
foreach ($h in $hits) {
  $out += [ordered]@{
    hwnd = [int]$h; pid = [CraneSys]::Pid($h); process = [CraneSys]::ProcessName($h);
    title = [CraneSys]::Title($h); class = [CraneSys]::ClassName($h);
    rect = [CraneSys]::RectOf($h); normal_rect = [CraneSys]::NormalRect($h);
    minimized = [CraneSys]::IsIconic($h); maximized = [CraneSys]::IsZoomed($h);
    visible = [CraneSys]::IsWindowVisible($h); foreground = ($h -eq $fg);
  }
}
@($out) | Select-Object -First ${limit} | ConvertTo-Json -Compress;
`;
    const { stdout: out } = await runPS(script);
    let windows = [];
    try {
      const parsed = JSON.parse(out.trim() || '[]');
      windows = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      windows = [];
    }
    return jsonOut({ ok: true, query, count: windows.length, windows });
  }
);

// ---------------------------------------------------------------------------
// Tool 11: get_window_info
// ---------------------------------------------------------------------------
server.tool(
  'get_window_info',
  'Describe one window in detail: title, class, process, executable path, rect, normal rect, minimized/maximized/visible/foreground flags.',
  {
    hwnd: z.string().optional().describe('Window handle as decimal string (from list_windows)'),
    title: z.string().optional().describe('Case-insensitive title substring; first match wins'),
  },
  async ({ hwnd, title }) => {
    if (!hwnd && !title) throw new Error('provide hwnd or title');
    const script = `
${SYS_HELPERS}
${PS_WIN_QUERY}
$target = Resolve-CraneTarget '${hwnd || ''}' '${(title || '').replace(/'/g, "''")}';
if ($target -eq [IntPtr]::Zero -or -not [CraneSys]::IsWindow($target)) { Write-Output 'NOT_FOUND'; exit 0 }
@{
  ok = $true; hwnd = [int]$target; title = [CraneSys]::Title($target); class = [CraneSys]::ClassName($target);
  pid = [CraneSys]::Pid($target); process = [CraneSys]::ProcessName($target); path = [CraneSys]::ProcessPath($target);
  rect = [CraneSys]::RectOf($target); normal_rect = [CraneSys]::NormalRect($target);
  minimized = [CraneSys]::IsIconic($target); maximized = [CraneSys]::IsZoomed($target);
  visible = [CraneSys]::IsWindowVisible($target); foreground = ([CraneSys]::GetForegroundWindow() -eq $target);
} | ConvertTo-Json -Compress;
`;
    const { stdout: out } = await runPS(script);
    if (out.trim() === 'NOT_FOUND') return jsonOut({ ok: false, error: 'window not found' });
    return jsonOut(JSON.parse(out.trim()));
  }
);

// ---------------------------------------------------------------------------
// Tool 12: set_window_state
// ---------------------------------------------------------------------------
server.tool(
  'set_window_state',
  'Change a window state: minimize, maximize, restore, focus (bring to front) or close (WM_CLOSE). Returns the resulting state.',
  {
    hwnd: z.string().optional().describe('Window handle as decimal string (from list_windows)'),
    title: z.string().optional().describe('Case-insensitive title substring; first match wins'),
    action: z.enum(['minimize', 'maximize', 'restore', 'focus', 'close']).describe('State change to apply'),
  },
  async ({ hwnd, title, action }) => {
    if (!hwnd && !title) throw new Error('provide hwnd or title');
    const script = `
${SYS_HELPERS}
${PS_WIN_QUERY}
$target = Resolve-CraneTarget '${hwnd || ''}' '${(title || '').replace(/'/g, "''")}';
if ($target -eq [IntPtr]::Zero -or -not [CraneSys]::IsWindow($target)) { Write-Output 'NOT_FOUND'; exit 0 }
$action = '${action}';
$applied = $false;
switch ($action) {
  'minimize' { $applied = [CraneSys]::ShowWindow($target, 6); break }
  'maximize' { $applied = [CraneSys]::ShowWindow($target, 3); break }
  'restore'  { $applied = [CraneSys]::ShowWindow($target, 9); break }
  'close'    { $applied = [CraneSys]::PostMessage($target, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero); break }
  'focus' {
    if ([CraneSys]::IsIconic($target)) { [CraneSys]::ShowWindow($target, 9) | Out-Null }
    $applied = [CraneSys]::SetForegroundWindow($target);
    if (-not $applied) {
      [CraneSys]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero);
      [CraneSys]::SetForegroundWindow($target) | Out-Null;
      [CraneSys]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero);
      Start-Sleep -Milliseconds 120;
      $applied = ([CraneSys]::GetForegroundWindow() -eq $target);
    }
    break
  }
}
Start-Sleep -Milliseconds 220;
$alive = [CraneSys]::IsWindow($target);
@{
  ok = [bool]$applied; action = $action; hwnd = [int]$target; alive = $alive;
  title = if ($alive) { [CraneSys]::Title($target) } else { '' };
  rect = if ($alive) { [CraneSys]::RectOf($target) } else { '' };
  minimized = if ($alive) { [CraneSys]::IsIconic($target) } else { $false };
  maximized = if ($alive) { [CraneSys]::IsZoomed($target) } else { $false };
  foreground = if ($alive) { ([CraneSys]::GetForegroundWindow() -eq $target) } else { $false };
} | ConvertTo-Json -Compress;
`;
    const { stdout: out } = await runPS(script);
    if (out.trim() === 'NOT_FOUND') return jsonOut({ ok: false, error: 'window not found' });
    return jsonOut(JSON.parse(out.trim()));
  }
);

// ---------------------------------------------------------------------------
// Tool 13: set_window_rect
// ---------------------------------------------------------------------------
server.tool(
  'set_window_rect',
  'Move and/or resize a window. Omitted x/y/width/height keep the current value. Restores a minimized window first.',
  {
    hwnd: z.string().optional().describe('Window handle as decimal string (from list_windows)'),
    title: z.string().optional().describe('Case-insensitive title substring; first match wins'),
    x: z.number().int().optional().describe('New left edge'),
    y: z.number().int().optional().describe('New top edge'),
    width: z.number().int().min(1).optional().describe('New width'),
    height: z.number().int().min(1).optional().describe('New height'),
  },
  async ({ hwnd, title, x, y, width, height }) => {
    if (!hwnd && !title) throw new Error('provide hwnd or title');
    if ([x, y, width, height].every((v) => v === undefined)) throw new Error('provide at least one of x/y/width/height');
    const px = x === undefined ? '$r.Left' : String(x);
    const py = y === undefined ? '$r.Top' : String(y);
    const pw = width === undefined ? '($r.Right - $r.Left)' : String(width);
    const ph = height === undefined ? '($r.Bottom - $r.Top)' : String(height);
    const script = `
${SYS_HELPERS}
${PS_WIN_QUERY}
$target = Resolve-CraneTarget '${hwnd || ''}' '${(title || '').replace(/'/g, "''")}';
if ($target -eq [IntPtr]::Zero -or -not [CraneSys]::IsWindow($target)) { Write-Output 'NOT_FOUND'; exit 0 }
if ([CraneSys]::IsIconic($target)) { [CraneSys]::ShowWindow($target, 9) | Out-Null; Start-Sleep -Milliseconds 180 }
if ([CraneSys]::IsZoomed($target)) { [CraneSys]::ShowWindow($target, 9) | Out-Null; Start-Sleep -Milliseconds 180 }
$r = New-Object CraneSys+RECT;
[CraneSys]::GetWindowRect($target, [ref]$r) | Out-Null;
$ok = [CraneSys]::SetWindowPos($target, [IntPtr]::Zero, ${px}, ${py}, ${pw}, ${ph}, (0x0004 -bor 0x0010));
Start-Sleep -Milliseconds 150;
@{ ok = [bool]$ok; hwnd = [int]$target; rect = [CraneSys]::RectOf($target); title = [CraneSys]::Title($target) } | ConvertTo-Json -Compress;
`;
    const { stdout: out } = await runPS(script);
    if (out.trim() === 'NOT_FOUND') return jsonOut({ ok: false, error: 'window not found' });
    return jsonOut(JSON.parse(out.trim()));
  }
);

// ---------------------------------------------------------------------------
// Tool 14: capture_window
// ---------------------------------------------------------------------------
server.tool(
  'capture_window',
  'Capture a single window to a PNG file using PrintWindow (works when the window is partially covered). Returns the saved path.',
  {
    hwnd: z.string().optional().describe('Window handle as decimal string (from list_windows)'),
    title: z.string().optional().describe('Case-insensitive title substring; first match wins'),
    output: z.string().optional().describe('Output PNG path (default: temp file)'),
  },
  async ({ hwnd, title, output }) => {
    if (!hwnd && !title) throw new Error('provide hwnd or title');
    const file = (output || os.tmpdir() + '/crane-win-' + Date.now() + '.png').replace(/\\/g, '/').replace(/'/g, "''");
    const script = `
${SYS_HELPERS}
${PS_WIN_QUERY}
Add-Type -AssemblyName System.Drawing;
$target = Resolve-CraneTarget '${hwnd || ''}' '${(title || '').replace(/'/g, "''")}';
if ($target -eq [IntPtr]::Zero -or -not [CraneSys]::IsWindow($target)) { Write-Output 'NOT_FOUND'; exit 0 }
$min = [CraneSys]::IsIconic($target);
$r = New-Object CraneSys+RECT;
[CraneSys]::GetWindowRect($target, [ref]$r) | Out-Null;
$w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top;
if ($w -le 0 -or $h -le 0) { Write-Output 'BAD_RECT'; exit 0 }
$bmp = New-Object System.Drawing.Bitmap $w, $h;
$g = [System.Drawing.Graphics]::FromImage($bmp);
$hdc = $g.GetHdc();
$ok = [CraneSys]::PrintWindow($target, $hdc, 2);
$g.ReleaseHdc($hdc); $g.Dispose();
$bmp.Save('${file}', [System.Drawing.Imaging.ImageFormat]::Png);
$bmp.Dispose();
@{ ok = [bool]$ok; saved_to = '${file}'; width = $w; height = $h; minimized = $min;
   note = if ($min) { 'window was minimized; the PNG may be blank - restore it first' } else { '' } } | ConvertTo-Json -Compress;
`;
    const { stdout: out } = await runPS(script, 45000);
    const t = out.trim();
    if (t === 'NOT_FOUND') return jsonOut({ ok: false, error: 'window not found' });
    if (t === 'BAD_RECT') return jsonOut({ ok: false, error: 'window has an empty rect' });
    return jsonOut(JSON.parse(t));
  }
);

// ---------------------------------------------------------------------------
// Tool 15: click_element
// ---------------------------------------------------------------------------
server.tool(
  'click_element',
  'Click a UI Automation element by its accessible name inside a window. Prefers InvokePattern, falls back to clicking the element centre.',
  {
    hwnd: z.string().optional().describe('Window handle as decimal string (from list_windows)'),
    title: z.string().optional().describe('Case-insensitive window title substring'),
    name: z.string().min(1).describe('Exact accessible name of the element (see read_window_controls)'),
    index: z.number().int().min(0).max(100).default(0).describe('Which match to click when names repeat'),
    restore_focus: z.boolean().default(true).describe('Re-activate the window before clicking'),
  },
  async ({ hwnd, title, name, index, restore_focus }) => {
    if (!hwnd && !title) throw new Error('provide hwnd or title');
    const script = `
${SYS_HELPERS}
${PS_WIN_QUERY}
Add-Type -AssemblyName UIAutomationClient;
Add-Type -AssemblyName UIAutomationTypes;
$target = Resolve-CraneTarget '${hwnd || ''}' '${(title || '').replace(/'/g, "''")}';
if ($target -eq [IntPtr]::Zero -or -not [CraneSys]::IsWindow($target)) { Write-Output 'NOT_FOUND'; exit 0 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($target);
if ($null -eq $root) { Write-Output 'NOT_FOUND'; exit 0 }
$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, '${name.replace(/'/g, "''")}');
$els = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond);
if ($els.Count -eq 0) { Write-Output 'NO_MATCH'; exit 0 }
if (${index} -ge $els.Count) { Write-Output 'INDEX_OUT_OF_RANGE'; exit 0 }
$el = $els.Item(${index});
$r = $el.Current.BoundingRectangle;
$wasForeground = ([CraneSys]::GetForegroundWindow() -eq $target);
if (-not $wasForeground -and $${restore_focus ? 'true' : 'false'}) {
  if ([CraneSys]::IsIconic($target)) { [CraneSys]::ShowWindow($target, 9) | Out-Null; Start-Sleep -Milliseconds 200 }
  [CraneSys]::SetForegroundWindow($target) | Out-Null;
  Start-Sleep -Milliseconds 200;
}
$how = 'invoke';
$ok = $false;
try {
  $pat = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);
  $pat.Invoke();
  $ok = $true;
} catch {
  $how = 'click';
  $cx = [int]($r.X + $r.Width / 2); $cy = [int]($r.Y + $r.Height / 2);
  [CraneSys]::SetCursorPos($cx, $cy) | Out-Null;
  Start-Sleep -Milliseconds 80;
  [CraneSys]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero);
  [CraneSys]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero);
  $ok = $true;
}
@{ ok = $ok; how = $how; matches = $els.Count; name = $el.Current.Name; type = $el.Current.LocalizedControlType;
   rect = "$([int]$r.X),$([int]$r.Y) $([int]$r.Width)x$([int]$r.Height)"; window = [CraneSys]::Title($target) } | ConvertTo-Json -Compress;
`;
    const { stdout: out } = await runPS(script, 45000);
    const t = out.trim();
    if (t === 'NOT_FOUND') return jsonOut({ ok: false, error: 'window not found' });
    if (t === 'NO_MATCH') return jsonOut({ ok: false, error: `no element named "${name}"` });
    if (t === 'INDEX_OUT_OF_RANGE') return jsonOut({ ok: false, error: `index ${index} out of range` });
    return jsonOut(JSON.parse(t));
  }
);

// ---------------------------------------------------------------------------
// Tool 16: get_mouse_position
// ---------------------------------------------------------------------------
server.tool('get_mouse_position', 'Get the current mouse cursor position in screen coordinates.', {}, async () => {
  const script = `
${SYS_HELPERS}
$p = New-Object CraneSys+POINT;
[CraneSys]::GetCursorPos([ref]$p) | Out-Null;
@{ ok = $true; x = $p.X; y = $p.Y } | ConvertTo-Json -Compress;
`;
  const { stdout } = await runPS(script);
  return jsonOut(JSON.parse(stdout.trim()));
});

// ---------------------------------------------------------------------------
// Tool 17: scroll_mouse
// ---------------------------------------------------------------------------
server.tool(
  'scroll_mouse',
  'Scroll the mouse wheel. Positive delta scrolls up, negative scrolls down (one notch = 120); optionally moves the cursor first.',
  {
    delta: z.number().int().describe('Scroll delta, multiples of 120 (positive = up)'),
    x: z.number().int().optional().describe('Move cursor to this X before scrolling'),
    y: z.number().int().optional().describe('Move cursor to this Y before scrolling'),
    notches: z.number().int().min(1).max(20).default(3).describe('How many wheel events to send'),
    interval_ms: z.number().int().min(0).max(200).default(40).describe('Delay between wheel events'),
  },
  async ({ delta, x, y, notches, interval_ms }) => {
    const moveFirst = x !== undefined && y !== undefined;
    const script = `
${SYS_HELPERS}
${moveFirst ? `[CraneSys]::SetCursorPos(${x}, ${y}) | Out-Null; Start-Sleep -Milliseconds 80;` : ''}
$d = ${delta};
$word = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$d), 0);
for ($i = 0; $i -lt ${notches}; $i++) {
  [CraneSys]::mouse_event(0x0800, 0, 0, $word, [UIntPtr]::Zero);
  Start-Sleep -Milliseconds ${interval_ms};
}
$p = New-Object CraneSys+POINT;
[CraneSys]::GetCursorPos([ref]$p) | Out-Null;
@{ ok = $true; delta = $d; notches = ${notches}; x = $p.X; y = $p.Y } | ConvertTo-Json -Compress;
`;
    const { stdout } = await runPS(script);
    return jsonOut(JSON.parse(stdout.trim()));
  }
);

// ---------------------------------------------------------------------------
// Tool 18: drag_mouse
// ---------------------------------------------------------------------------
server.tool(
  'drag_mouse',
  'Press the left button at (from_x, from_y), move to (to_x, to_y) in steps, then release. Useful for drag-and-drop and slider/scrollbar handles.',
  {
    from_x: z.number().int().describe('Drag start X'),
    from_y: z.number().int().describe('Drag start Y'),
    to_x: z.number().int().describe('Drag end X'),
    to_y: z.number().int().describe('Drag end Y'),
    duration_ms: z.number().int().min(0).max(5000).default(400).describe('Total drag duration'),
  },
  async ({ from_x, from_y, to_x, to_y, duration_ms }) => {
    const steps = Math.max(1, Math.min(60, Math.round(duration_ms / 20) || 1));
    const delay = Math.max(0, Math.round(duration_ms / steps));
    const script = `
${SYS_HELPERS}
[CraneSys]::SetCursorPos(${from_x}, ${from_y}) | Out-Null;
Start-Sleep -Milliseconds 90;
[CraneSys]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero);
Start-Sleep -Milliseconds 90;
for ($i = 1; $i -le ${steps}; $i++) {
  $nx = [int](${from_x} + (${to_x} - ${from_x}) * $i / ${steps});
  $ny = [int](${from_y} + (${to_y} - ${from_y}) * $i / ${steps});
  [CraneSys]::SetCursorPos($nx, $ny) | Out-Null;
  Start-Sleep -Milliseconds ${delay};
}
[CraneSys]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero);
@{ ok = $true; from = "${from_x},${from_y}"; to = "${to_x},${to_y}"; steps = ${steps} } | ConvertTo-Json -Compress;
`;
    const { stdout } = await runPS(script);
    return jsonOut(JSON.parse(stdout.trim()));
  }
);

// ---------------------------------------------------------------------------
// Tool 19: get_clipboard
// ---------------------------------------------------------------------------
server.tool('get_clipboard', 'Read the current clipboard text.', {}, async () => {
  const script = `
Add-Type -AssemblyName System.Windows.Forms;
$t = '';
for ($i = 0; $i -lt 5; $i++) {
  try { if ([System.Windows.Forms.Clipboard]::ContainsText()) { $t = [System.Windows.Forms.Clipboard]::GetText() }; break }
  catch { Start-Sleep -Milliseconds 120 }
}
@{ ok = $true; length = $t.Length; text = $t } | ConvertTo-Json -Compress;
`;
  const { stdout } = await runPS(script);
  return jsonOut(JSON.parse(stdout.trim()));
});

// ---------------------------------------------------------------------------
// Tool 20: set_clipboard
// ---------------------------------------------------------------------------
server.tool(
  'set_clipboard',
  'Replace the clipboard text. Accepts arbitrary Unicode/multi-line content safely (transferred base64 to the shell).',
  {
    text: z.string().describe('Text to place on the clipboard'),
  },
  async ({ text }) => {
    const b64 = Buffer.from(text, 'utf8').toString('base64');
    const script = `
Add-Type -AssemblyName System.Windows.Forms;
$text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'));
$done = $false;
for ($i = 0; $i -lt 5; $i++) {
  try {
    if ($text.Length -eq 0) { [System.Windows.Forms.Clipboard]::Clear() } else { [System.Windows.Forms.Clipboard]::SetText($text) }
    $done = $true; break
  } catch { Start-Sleep -Milliseconds 120 }
}
if (-not $done) { throw 'clipboard is locked by another process' }
@{ ok = $true; length = $text.Length } | ConvertTo-Json -Compress;
`;
    const { stdout } = await runPS(script);
    return jsonOut(JSON.parse(stdout.trim()));
  }
);

// ---------------------------------------------------------------------------
// Tool 21: list_monitors
// ---------------------------------------------------------------------------
server.tool(
  'list_monitors',
  'Enumerate displays with their bounds and work areas (multi-monitor aware).',
  {},
  async () => {
    const script = `
Add-Type -AssemblyName System.Windows.Forms;
$out = @();
foreach ($s in [System.Windows.Forms.Screen]::AllScreens) {
  $b = $s.Bounds; $w = $s.WorkingArea;
  $out += [ordered]@{
    device = $s.DeviceName; primary = $s.Primary;
    bounds = "$($b.X),$($b.Y) $($b.Width)x$($b.Height)";
    working_area = "$($w.X),$($w.Y) $($w.Width)x$($w.Height)";
    scale_hint = 'bounds are in physical pixels as reported by WinForms';
  }
}
@($out) | ConvertTo-Json -Compress;
`;
    const { stdout } = await runPS(script);
    let monitors = [];
    try {
      const parsed = JSON.parse(stdout.trim() || '[]');
      monitors = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      monitors = [];
    }
    return jsonOut({ ok: true, count: monitors.length, monitors });
  }
);

// ---------------------------------------------------------------------------
// Tool 22: get_system_info
// ---------------------------------------------------------------------------
server.tool(
  'get_system_info',
  'Report OS version, uptime, CPU, memory, fixed disks and primary screen geometry.',
  {},
  async () => {
    const script = `
Add-Type -AssemblyName System.Windows.Forms;
$os = Get-CimInstance Win32_OperatingSystem;
$cs = Get-CimInstance Win32_ComputerSystem;
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1;
$disks = @();
foreach ($d in (Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3')) {
  if ($null -eq $d.Size) { continue }
  $disks += [ordered]@{
    name = $d.DeviceID;
    fs = $d.FileSystem;
    total_gb = [math]::Round($d.Size / 1GB, 1);
    free_gb = [math]::Round($d.FreeSpace / 1GB, 1);
  }
}
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;
@{
  ok = $true;
  os = $os.Caption; version = $os.Version; build = $os.BuildNumber;
  uptime_hours = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1);
  computer = $cs.Name; user = $env:USERNAME; domain = $cs.Domain;
  cpu = $cpu.Name; cores = $cpu.NumberOfCores; logical = $cpu.NumberOfLogicalProcessors;
  memory_total_gb = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1);
  memory_free_gb = [math]::Round($os.FreePhysicalMemory / 1MB, 1);
  primary_screen = "$($b.Width)x$($b.Height)";
  powershell = $PSVersionTable.PSVersion.ToString();
  disks = $disks;
} | ConvertTo-Json -Compress -Depth 5;
`;
    const { stdout } = await runPS(script, 45000);
    return jsonOut(JSON.parse(stdout.trim()));
  }
);

// ---------------------------------------------------------------------------
const transport = new StdioServerTransport();
await server.connect(transport);
console.error('crane-desktop-ops MCP server ready (stdio)');
