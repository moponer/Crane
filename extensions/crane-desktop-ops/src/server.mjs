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

const server = new McpServer({
  name: 'crane-desktop-ops',
  version: '0.2.1',
});

// ---------------------------------------------------------------------------
// Tool 1: list_windows
// ---------------------------------------------------------------------------
server.tool(
  'list_windows',
  'List all visible top-level windows with title, process, position and size.',
  {},
  async () => {
    const script = `
${WIN_HELPERS}
$wins = New-Object System.Collections.ArrayList;
$cb = [CraneWin+EnumWindowsProc]{ param($h, $lp)
  if (-not [CraneWin]::IsWindowVisible($h)) { return $true }
  if ([CraneWin]::GetWindowTextLength($h) -eq 0) { return $true }
  $sb = New-Object System.Text.StringBuilder 512;
  [CraneWin]::GetWindowText($h, $sb, 512) | Out-Null;
  $pid2 = 0; [CraneWin]::GetWindowThreadProcessId($h, [ref]$pid2) | Out-Null;
  $r = New-Object CraneWin+RECT;
  [CraneWin]::GetWindowRect($h, [ref]$r) | Out-Null;
  $name = '';
  try { $name = (Get-Process -Id $pid2 -ErrorAction Stop).ProcessName } catch {}
  [void]$wins.Add([ordered]@{
    hwnd = [int]$h; pid = $pid2; process = $name; title = $sb.ToString();
    rect = "$([int]$r.Left),$([int]$r.Top) $($r.Right - $r.Left)x$($r.Bottom - $r.Top)";
  });
  return $true;
};
[CraneWin]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null;
$wins.ToArray() | ConvertTo-Json -Compress;
`;
    const { stdout: out } = await runPS(script);
    let data;
    try {
      data = JSON.parse(out.trim() || '[]');
      if (!Array.isArray(data)) data = [data];
    } catch {
      data = [];
    }
    return jsonOut({ ok: true, count: data.length, windows: data });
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
const transport = new StdioServerTransport();
await server.connect(transport);
console.error('crane-desktop-ops MCP server ready (stdio)');
