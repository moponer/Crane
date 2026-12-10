#!/usr/bin/env node
/**
 * Offline smoke test for crane-notify.
 *
 * No real chat platform is contacted: a throwaway HTTP server on 127.0.0.1 plays
 * the webhook receiver, and the extension is pointed at it through
 * CRANE_NOTIFY_CHANNELS. Verifies MCP handshake, tool listing, a real deliver(),
 * the broadcast fan-out and the generic send_webhook path.
 *
 * Run: node test/smoke.mjs
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.join(here, '..', 'src', 'server.mjs');

const received = [];
const receiver = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    let parsed = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
    received.push({ path: req.url, headers: req.headers, body: parsed ?? body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, errcode: 0 }));
  });
});

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exitCode = 1;
}

await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
const port = receiver.address().port;
const hook = `http://127.0.0.1:${port}/notify`;

const child = spawn(process.execPath, [serverEntry], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: {
    ...process.env,
    CRANE_NOTIFY_CONFIG: path.join(here, 'nonexistent.json'),
    CRANE_NOTIFY_CHANNELS: JSON.stringify({
      defaults: ['local-a'],
      channels: {
        'local-a': { type: 'webhook', webhook: hook, extra: { from: 'smoke-a' } },
        'local-b': { type: 'slack', webhook: hook },
      },
    }),
  },
});

let stderr = '';
child.stderr.on('data', (chunk) => (stderr += chunk));

let buffer = '';
const pending = new Map();
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  const payload = { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 15000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.error) reject(new Error(`${method}: ${JSON.stringify(msg.error)}`));
      else resolve(msg.result);
    });
    child.stdin.write(JSON.stringify(payload) + '\n');
  });
}

function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) + '\n');
}

/** MCP tool results come back as { content: [{ type: 'text', text }] }. */
function parseTool(result) {
  const text = result?.content?.[0]?.text ?? '';
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

try {
  const init = await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'crane-notify-smoke', version: '0' },
  });
  console.log(`INIT OK: ${init.serverInfo?.name} v${init.serverInfo?.version}`);

  notify('notifications/initialized');

  const tools = await rpc('tools/list');
  const names = (tools.tools ?? []).map((t) => t.name);
  console.log(`TOOLS (${names.length}): ${names.join(', ')}`);
  const expected = [
    'list_channels',
    'send_text',
    'send_markdown',
    'send_dingtalk',
    'send_feishu',
    'send_wecom',
    'send_slack',
    'send_telegram',
    'send_webhook',
    'notify_broadcast',
    'notify_task_done',
  ];
  for (const name of expected) {
    if (!names.includes(name)) fail(`missing tool ${name}`);
  }

  const listed = parseTool(await rpc('tools/call', { name: 'list_channels', arguments: {} }));
  console.log(`CHANNELS: ${listed.channels?.map((c) => `${c.name}:${c.type}`).join(', ')}`);
  if (listed.channels?.length !== 2) fail(`expected 2 channels, got ${listed.channels?.length}`);
  if (listed.defaults?.[0] !== 'local-a') fail('defaults not echoed');

  const sent = parseTool(await rpc('tools/call', { name: 'send_text', arguments: { text: 'hello crane' } }));
  console.log(`SEND_TEXT: ${JSON.stringify(sent.results)}`);
  if (!sent.ok) fail('send_text did not succeed');
  const first = received.at(-1);
  if (first?.body?.text !== 'hello crane') fail(`webhook body mismatch: ${JSON.stringify(first?.body)}`);
  if (first?.body?.from !== 'smoke-a') fail('channel extra fields not forwarded');

  const broadcast = parseTool(
    await rpc('tools/call', { name: 'notify_broadcast', arguments: { markdown: '## build ok', all: true } })
  );
  console.log(`BROADCAST: sent=${broadcast.sent}/${broadcast.total}`);
  if (broadcast.total !== 2) fail(`expected 2 targets, got ${broadcast.total}`);
  if (broadcast.sent !== 2) fail('broadcast did not reach every channel');
  const slackBody = received.filter((r) => r.body?.text === '## build ok');
  if (slackBody.length < 1) fail('markdown body never arrived');

  const hookResult = parseTool(
    await rpc('tools/call', {
      name: 'send_webhook',
      arguments: { url: hook, payload: { event: 'deploy', ok: true }, headers: { 'x-source': 'crane-smoke' } },
    })
  );
  console.log(`SEND_WEBHOOK: http=${hookResult.http} ok=${hookResult.ok}`);
  if (!hookResult.ok) fail('send_webhook failed');
  const hookCall = received.at(-1);
  if (hookCall?.body?.event !== 'deploy') fail('send_webhook payload not delivered');
  if (hookCall?.headers?.['x-source'] !== 'crane-smoke') fail('custom header not sent');

  // Rejected calls surface as an isError tool result, not a JSON-RPC error.
  const blocked = await rpc('tools/call', { name: 'send_webhook', arguments: { url: 'http://evil.example.com/x', payload: {} } });
  const blockedText = blocked?.content?.[0]?.text ?? '';
  console.log(`HTTPS GUARD: isError=${Boolean(blocked?.isError)} ${blockedText.slice(0, 90)}`);
  if (!blocked?.isError || !blockedText.includes('https://')) fail('non-https remote webhook should have been rejected');

  if (stderr.includes('MCP server ready')) console.log('STDERR BANNER OK');
} catch (e) {
  fail(e.message);
} finally {
  child.stdin.end();
  child.kill();
  receiver.close();
  setTimeout(() => process.exit(process.exitCode ?? 0), 100);
}
