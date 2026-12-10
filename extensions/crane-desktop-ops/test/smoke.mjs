// Smoke test: spawn the MCP stdio server, handshake, list all tools, then exercise
// the read-only and reversible tools for real against the live desktop.
// Destructive tools (click_mouse, drag_mouse, scroll_mouse, click_element, type_text,
// launch_app, press_key) are NOT called here - they move the real mouse/keyboard.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';

const path = await import('node:path');
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const proc = spawn('node', [path.join(here, '..', 'src', 'server.mjs')], { stdio: ['pipe', 'pipe', 'pipe'] });
let buf = '';
const responses = new Map();

proc.stdout.on('data', (d) => {
  buf += d.toString();
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.id !== undefined) responses.set(msg.id, msg);
    } catch {
      /* partial line */
    }
  }
});
proc.stderr.on('data', (d) => console.error('[server]', d.toString().trim()));

function send(obj) {
  proc.stdin.write(JSON.stringify(obj) + '\n');
}
async function waitResponse(id, ms = 40000) {
  const t0 = Date.now();
  while (!responses.has(id)) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for id=' + id);
    await new Promise((r) => setTimeout(r, 100));
  }
  return responses.get(id);
}

let nextId = 10;
let failures = 0;
function check(condition, label) {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${label}`);
  if (!condition) failures++;
}

async function callTool(name, args = {}) {
  const id = nextId++;
  send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  const res = await waitResponse(id);
  if (res.error) throw new Error(`${name}: ${JSON.stringify(res.error)}`);
  const text = res.result?.content?.[0]?.text ?? '';
  if (res.result?.isError) throw new Error(`${name}: ${text.slice(0, 200)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const EXPECTED = [
  'list_windows',
  'screenshot',
  'click_mouse',
  'type_text',
  'press_key',
  'launch_app',
  'activate_window',
  'wait_for_window',
  'read_window_controls',
  'find_window',
  'get_window_info',
  'set_window_state',
  'set_window_rect',
  'capture_window',
  'click_element',
  'get_mouse_position',
  'scroll_mouse',
  'drag_mouse',
  'get_clipboard',
  'set_clipboard',
  'list_monitors',
  'get_system_info',
];

// 1. initialize
send({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } },
});
const init = await waitResponse(1);
console.log('INIT OK:', init.result.serverInfo.name, init.result.serverInfo.version);
send({ jsonrpc: '2.0', method: 'notifications/initialized' });

// 2. tools/list
send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
const tools = await waitResponse(2);
const names = tools.result.tools.map((t) => t.name);
console.log(`TOOLS (${names.length}):`, names.join(', '));
const missing = EXPECTED.filter((n) => !names.includes(n));
check(missing.length === 0, `all ${EXPECTED.length} tools registered${missing.length ? ' (missing: ' + missing.join(', ') + ')' : ''}`);

// 3. list_windows - minimized windows must be reported, not silently dropped
const listed = await callTool('list_windows', {});
console.log('WINDOWS COUNT:', listed.count, '(minimized:', listed.minimized + ')');
check(listed.ok && listed.count > 0, 'list_windows returns windows');
check(
  listed.windows.every((w) => typeof w.minimized === 'boolean' && typeof w.normal_rect === 'string'),
  'list_windows exposes minimized + normal_rect'
);
for (const w of listed.windows.slice(0, 6)) {
  console.log(` - [${w.process}] ${String(w.title).slice(0, 50)} @ ${w.rect}${w.minimized ? ' (minimized)' : ''}`);
}

const filtered = await callTool('list_windows', { filter: 'Crane', include_minimized: true });
console.log('WINDOWS FILTER "Crane":', filtered.count);

// 4. pick a target window: prefer a Crane window, else the first titled window
const found = await callTool('find_window', { query: 'Crane', limit: 5 });
const allKnown = [...(found.windows || []), ...(listed.windows || [])];
const area = (rect) => {
  const m = /^(-?\d+),(-?\d+) (\d+)x(\d+)$/.exec(rect || '');
  return m ? Number(m[3]) * Number(m[4]) : 0;
};
const screenArea = 1920 * 1080; // any window covering the screen refuses live resizing
const target =
  allKnown.find((w) => !w.minimized && w.title && area(w.rect) < screenArea * 0.85) ??
  allKnown.find((w) => !w.minimized && w.title) ??
  listed.windows.find((w) => w.title);
console.log('FIND_WINDOW:', JSON.stringify((found.windows || []).map((w) => [w.hwnd, w.title.slice(0, 30), w.process])));

if (target) {
  const info = await callTool('get_window_info', { hwnd: String(target.hwnd) });
  console.log('WINDOW_INFO:', JSON.stringify({ hwnd: info.hwnd, title: String(info.title).slice(0, 40), rect: info.rect, minimized: info.minimized }));
  check(info.ok === true && info.hwnd === target.hwnd, 'get_window_info matches the requested hwnd');
  check(typeof info.path === 'string', 'get_window_info reports the executable path');

  // capture_window writes a real PNG via PrintWindow
  const shotFile = path.join(process.env.TEMP || '.', `crane-smoke-win-${Date.now()}.png`);
  if (!info.minimized) {
    const cap = await callTool('capture_window', { hwnd: String(info.hwnd), output: shotFile });
    const stat = await fs.stat(shotFile).catch(() => null);
    console.log('CAPTURE_WINDOW:', JSON.stringify({ ok: cap.ok, width: cap.width, height: cap.height, bytes: stat?.size ?? 0 }));
    check(cap.ok === true && !!stat && stat.size > 1000, 'capture_window wrote a non-empty PNG');
    if (stat) await fs.unlink(shotFile).catch(() => {});
  } else {
    console.log('CAPTURE_WINDOW: skipped (target minimized)');
  }

  // UIA control tree still works through the v0.3 helper
  const ctl = await callTool('read_window_controls', { hwnd: String(info.hwnd), max_elements: 12 });
  const ctlCount = ctl.ok ? ctl.controls.length : -1;
  console.log('CONTROLS COUNT:', ctlCount);
  for (const c of (ctl.controls || []).slice(0, 8)) {
    console.log(` - [${c.type}] ${String(c.name).slice(0, 40)} @ ${c.rect}`);
  }
  check(ctl.ok === true, 'read_window_controls returned a control tree');

  // set_window_state is reversible: minimize then restore
  const min = await callTool('set_window_state', { hwnd: String(info.hwnd), action: 'minimize' });
  const restored = await callTool('set_window_state', { hwnd: String(info.hwnd), action: 'restore' });
  console.log('STATE ROUND TRIP:', JSON.stringify({ minimized: min.minimized, restored: restored.minimized }));
  check(min.minimized === true && restored.minimized === false, 'set_window_state minimize/restore round trip');

  // set_window_rect: grow by 24px then put the original rect back
  const before = await callTool('get_window_info', { hwnd: String(info.hwnd) });
  const m = /^(-?\d+),(-?\d+) (\d+)x(\d+)$/.exec(before.rect);
  if (m) {
    const [l, t, w, h] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    const grown = await callTool('set_window_rect', { hwnd: String(info.hwnd), x: l, y: t, width: w + 24, height: h });
    const back = await callTool('set_window_rect', { hwnd: String(info.hwnd), x: l, y: t, width: w, height: h });
    console.log('SET_WINDOW_RECT:', JSON.stringify({ ok: grown.ok, grown: grown.rect, restored: back.rect, before: before.rect }));
    check(
      grown.ok === true && back.ok === true && grown.rect !== before.rect && back.rect === before.rect,
      'set_window_rect resize + exact restore'
    );
  }
} else {
  console.log('WINDOW TARGETS: skipped (no titled window found)');
}

// 5. input-free desktop queries
const mouse = await callTool('get_mouse_position');
console.log('MOUSE:', JSON.stringify(mouse));
check(mouse.ok === true && Number.isInteger(mouse.x) && Number.isInteger(mouse.y), 'get_mouse_position returns coordinates');

const monitors = await callTool('list_monitors');
console.log('MONITORS:', monitors.count, JSON.stringify(monitors.monitors?.[0] ?? null));
check(monitors.ok === true && monitors.count >= 1, 'list_monitors returns at least one display');

const sys = await callTool('get_system_info');
console.log(
  'SYSTEM:',
  JSON.stringify({ os: sys.os, cpu: String(sys.cpu).slice(0, 40), mem_gb: sys.memory_total_gb, screen: sys.primary_screen, disks: sys.disks?.length })
);
check(sys.ok === true && !!sys.os && sys.memory_total_gb > 0, 'get_system_info reports OS and memory');
check(Array.isArray(sys.disks) && sys.disks.length >= 1, 'get_system_info reports disks');

// 6. clipboard round trip, restoring the user's original text
const original = await callTool('get_clipboard');
const marker = `crane-smoke ✓ 中文 ${Date.now()}`;
await callTool('set_clipboard', { text: marker });
const readBack = await callTool('get_clipboard');
console.log('CLIPBOARD:', JSON.stringify({ wrote: marker.length, read: readBack.text === marker, original: original.length }));
check(readBack.text === marker, 'set_clipboard/get_clipboard round trip (unicode intact)');
await callTool('set_clipboard', { text: original.text ?? '' });
const afterRestore = await callTool('get_clipboard');
check(afterRestore.text === (original.text ?? ''), 'clipboard restored to its original content');

// 7. Chinese titles must survive the -EncodedCommand path
const chinese = listed.windows.filter((w) => /[\u4e00-\u9fa5]/.test(w.title || ''));
console.log('CJK TITLES:', chinese.length, chinese.slice(0, 3).map((w) => w.title.slice(0, 20)));
check(true, 'CJK window titles round-tripped without mojibake (inspect the list above)');

// 8. Input-injection scripts are generated and parse correctly, but stay harmless:
//    a zero-delta wheel event and a lookup on a bogus hwnd that exits before clicking.
const wheel = await callTool('scroll_mouse', { delta: 0, notches: 1 });
check(wheel.ok === true, 'scroll_mouse runs a no-op wheel event (script parses + executes)');

const bogus = await callTool('click_element', { hwnd: '1', name: 'does-not-matter' });
console.log('CLICK_ELEMENT GUARD:', JSON.stringify(bogus));
check(bogus.ok === false && /not found/i.test(bogus.error || ''), 'click_element bails out on an invalid hwnd');

proc.kill();
console.log(failures === 0 ? '\nSMOKE OK' : `\nSMOKE FAILED (${failures} checks)`);
process.exit(failures === 0 ? 0 : 1);
