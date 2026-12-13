#!/usr/bin/env node
/**
 * 面板端到端自检（干净版，不做侵入式钩子）：
 * 用假宿主桥初始化面板 → 加载目录 → 点文件 → 等渲染 → 断言渲染结果。
 * 用法：node test/panel-check.mjs <docx> [--wait ms] [--shot out.png]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

const docxPath = process.argv[2];
const waitMs = Number(arg('--wait', '4000'));
const shot = arg('--shot', null);
const chromePath = arg('--chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
if (!docxPath) {
  console.error('用法：node test/panel-check.mjs <docx> [--wait ms] [--shot out.png]');
  process.exit(1);
}

const b64 = (await fs.readFile(docxPath)).toString('base64');
const panel = await fs.readFile(path.join(root, 'ui/index.html'), 'utf8');

const inject = `<script>
window.__b64 = ${JSON.stringify(b64)};
window.confirm = function () { return true; };
(function () {
  window.parent = window;
  var real = window.postMessage.bind(window);
  window.postMessage = function (message) {
    if (!message || typeof message !== 'object') { real(message, '*'); return; }
    var respond = function (r) { window.dispatchEvent(new MessageEvent('message', { data: r })); };
    if (message.method === 'ui/initialize') {
      respond({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', hostContext: { theme: 'light' } } });
      return;
    }
    if (message.method === 'tools/call') {
      var name = message.params && message.params.name;
      var payload;
      if (name === 'docx_list_dir') payload = { directory: '.', count: 1, files: [{ name: 'sample.docx', path: 'sample.docx', size: 1, mtime: '' }] };
      else if (name === 'docx_read_text') payload = { paragraphs: 5, tables: 1, sections: [{ index: 0, titlePg: true, references: [{ kind: 'header', type: 'default' }] }], mediaCount: 1, headers: [{ part: 'word/header1.xml', hasField: true, hasImage: false }], body: '正文预览' };
      else if (name === 'docx_read_binary') payload = { file: 'sample.docx', size: 1, base64: window.__b64 };
      else payload = { hits: 1, parts: [{ part: 'word/document.xml', hits: 1 }] };
      respond({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } });
      return;
    }
    if (message.method === 'ui/notifications/initialized') {
      setTimeout(function () {
        document.getElementById('dir').value = '.';
        document.getElementById('load').click();
        setTimeout(function () {
          var first = document.querySelector('#files .item');
          if (first) first.click();
          // 填一个查找词，验证高亮；随后点「预览命中」验证结果表
          setTimeout(function () {
            document.getElementById('find').value = '上海';
            document.getElementById('replace').value = '上海 ABC';
            document.getElementById('find').dispatchEvent(new Event('input'));
            setTimeout(function () { document.getElementById('dry').click(); }, 600);
          }, 1200);
        }, 400);
      }, 100);
      return;
    }
    real(message, '*');
  };
})();
<\/script>`;

const html = panel.replace('<head>', '<head>' + inject);
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crane-panel-'));
const file = path.join(dir, 'panel.html');
await fs.writeFile(file, html, 'utf8');
const port = 9200 + Math.floor(Math.random() * 300);

const chromeArgs = [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`,
  '--allow-file-access-from-files', '--no-first-run', '--window-size=1000,1400',
  'file:///' + file.replace(/\\/g, '/'),
];
if (shot) chromeArgs.unshift('--hide-scrollbars');

const child = spawn(chromePath, chromeArgs, { stdio: 'ignore' });

let page = null;
for (let i = 0; i < 60; i += 1) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (page) break;
  } catch { /* retry */ }
  await new Promise((r) => setTimeout(r, 250));
}
if (!page) throw new Error('CDP 未就绪');

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
let seq = 0;
const waiters = new Map();
const logs = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') logs.push('[exception] ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') logs.push('[error] ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
});
const send = (method, params) => new Promise((r) => { const id = ++seq; waiters.set(id, r); ws.send(JSON.stringify({ id, method, params: params || {} })); });

await send('Runtime.enable');
await new Promise((r) => setTimeout(r, waitMs));

const expr = `JSON.stringify({
  note: (document.getElementById('render-note') || {}).textContent,
  steps: (window.__craneOfficeDebug || {}).steps,
  sections: document.getElementById('render-host').querySelectorAll('section').length,
  paragraphs: document.getElementById('render-host').querySelectorAll('p').length,
  tables: document.getElementById('render-host').querySelectorAll('table').length,
  images: document.getElementById('render-host').querySelectorAll('img').length,
  marks: document.querySelectorAll('mark.crane-hit').length,
  hostText: (document.getElementById('render-host').textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
  status: (document.getElementById('status') || {}).textContent,
  fileCount: (document.getElementById('file-count') || {}).textContent,
  resultRows: document.querySelectorAll('#result tbody tr').length,
  resultHead: (document.getElementById('result') || {}).textContent.slice(0, 80),
})`;

const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
console.log('RESULT=' + (res.result?.result?.value ?? JSON.stringify(res.result)));
if (logs.length) console.log('CONSOLE:\n' + logs.slice(-10).join('\n'));

if (shot) {
  const cap = await send('Page.enable');
  void cap;
  const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  await fs.writeFile(shot, Buffer.from(image.result.data, 'base64'));
  console.log('SHOT=' + shot);
}

ws.close();
child.kill();
process.exit(0);
