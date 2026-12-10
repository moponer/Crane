// Smoke test: spawn the MCP stdio server, do initialize handshake + tools/list + one tool call
import { spawn } from 'node:child_process';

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
    } catch { /* partial */ }
  }
});
proc.stderr.on('data', (d) => console.error('[server]', d.toString().trim()));

function send(obj) {
  proc.stdin.write(JSON.stringify(obj) + '\n');
}
async function waitResponse(id, ms = 20000) {
  const t0 = Date.now();
  while (!responses.has(id)) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for id=' + id);
    await new Promise((r) => setTimeout(r, 100));
  }
  return responses.get(id);
}

// 1. initialize
send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } } });
const init = await waitResponse(1);
console.log('INIT OK:', init.result.serverInfo.name, init.result.serverInfo.version);
send({ jsonrpc: '2.0', method: 'notifications/initialized' });

// 2. tools/list
send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
const tools = await waitResponse(2);
console.log('TOOLS:', tools.result.tools.map((t) => t.name).join(', '));

// 3. call list_windows
send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_windows', arguments: {} } });
const wins = await waitResponse(3, 30000);
const parsed = JSON.parse(wins.result.content[0].text);
console.log('WINDOWS COUNT:', parsed.windows.length);
for (const w of parsed.windows.slice(0, 6)) {
  console.log(` - [${w.process}] ${String(w.title).slice(0, 60)} @ ${w.rect}`);
}

// 4. activate_window (Crane electron window) + read controls
send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'activate_window', arguments: { title: 'Crane' } } });
const act = await waitResponse(4, 30000);
const actRes = JSON.parse(act.result.content[0].text);
console.log('ACTIVATE:', JSON.stringify(actRes));

if (actRes.ok) {
  send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'read_window_controls', arguments: { hwnd: String(actRes.hwnd), max_elements: 12 } } });
  const ctl = await waitResponse(5, 30000);
  const ctlRes = JSON.parse(ctl.result.content[0].text);
  console.log('CONTROLS COUNT:', ctlRes.ok ? ctlRes.controls.length : 'FAILED');
  for (const c of (ctlRes.controls || []).slice(0, 10)) {
    console.log(` - [${c.type}] ${String(c.name).slice(0, 50)} @ ${c.rect}`);
  }
}

proc.kill();
process.exit(0);
