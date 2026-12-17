#!/usr/bin/env node
/**
 * 面板端到端自检（脏检查版）：假宿主桥初始化面板 → 加载目录 → 点文件 → 等预览 → 断言。
 *
 * 支持 docx（渲染预览 + 高亮）、xlsx（表格预览）、pptx（文本卡片）与 pdf（画布渲染 + 按页文本），
 * 用真实内核产出假桥数据，避免"假数据通过、真数据失败"。
 *
 * 用法：node test/panel-check.mjs <file.docx|file.xlsx|file.pptx|file.pdf> [--wait ms] [--shot out.png]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { inspectDocx, openDocx, partText, DOCX_MAIN } from '../src/docx.mjs';
import { inspectXlsx, readXlsx } from '../src/xlsx.mjs';
import { inspectPptx, openPptx, readPptx } from '../src/pptx.mjs';
import { extractPdfText, inspectPdf } from '../src/pdf.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

const filePath = process.argv[2];
const waitMs = Number(arg('--wait', '5000'));
const shot = arg('--shot', null);
const chromePath = arg('--chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
if (!filePath) {
  console.error('用法：node test/panel-check.mjs <file.docx|file.xlsx> [--wait ms] [--shot out.png]');
  process.exit(1);
}

const kind = /\.xlsx$/i.test(filePath) ? 'xlsx' : /\.pptx$/i.test(filePath) ? 'pptx' : /\.pdf$/i.test(filePath) ? 'pdf' : 'docx';
const buffer = await fs.readFile(filePath);
const b64 = buffer.toString('base64');
const baseName = path.basename(filePath);
const panel = await fs.readFile(path.join(root, 'ui/index.html'), 'utf8');

// 用真实内核准备假桥的返回值
let docxText = null;
let xlsxInfo = null;
let xlsxData = null;
let pptxInfo = null;
let pptxData = null;
let pdfInfo = null;
let pdfText = null;
if (kind === 'docx') {
  const doc = openDocx(buffer);
  const info = inspectDocx(doc);
  docxText = {
    paragraphs: info.paragraphs,
    tables: info.tables,
    sections: info.sections,
    mediaCount: info.mediaCount,
    headers: info.parts.headers.map(({ name }) => ({
      part: name,
      hasImage: false,
      hasField: false,
    })),
    body: partText(await (async () => (await import('../src/docx.mjs')).entryText(doc, DOCX_MAIN))()).slice(0, 300),
  };
  // 补上页眉的真实 hasField/hasImage
  const { entryText } = await import('../src/docx.mjs');
  docxText.headers = info.parts.headers.map(({ name }) => {
    const xml = entryText(doc, name) ?? '';
    return {
      part: name,
      hasImage: /<w:drawing\b|<w:pict\b/.test(xml),
      hasField: /<w:fldSimple\b|<w:instrText\b/.test(xml),
    };
  });
} else if (kind === 'pptx') {
  const pptx = openPptx(buffer);
  pptxInfo = inspectPptx(pptx);
  pptxData = readPptx(pptx, { includeNotes: true });
} else if (kind === 'pdf') {
  pdfInfo = await inspectPdf(filePath);
  pdfText = await extractPdfText({ filePath });
} else {
  xlsxInfo = await inspectXlsx(filePath);
  xlsxData = await readXlsx({ filePath, limit: 200 });
}

const inject = `<script>
window.__b64 = ${JSON.stringify(b64)};
(function () {
  var DOCX_TEXT = ${JSON.stringify(docxText)};
  var XLSX_INFO = ${JSON.stringify(xlsxInfo)};
  var XLSX_DATA = ${JSON.stringify(xlsxData)};
  var PPTX_INFO = ${JSON.stringify(pptxInfo)};
  var PPTX_DATA = ${JSON.stringify(pptxData)};
  var PDF_INFO = ${JSON.stringify(pdfInfo)};
  var PDF_TEXT = ${JSON.stringify(pdfText)};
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
      if (name === 'office_list_dir') payload = { directory: '.', count: 1, files: [{ name: ${JSON.stringify(baseName)}, path: '.', kind: ${JSON.stringify(kind)}, size: ${buffer.length}, mtime: '' }] };
      else if (name === 'docx_read_text') payload = DOCX_TEXT;
      else if (name === 'docx_read_binary') payload = { file: '.', size: 1, base64: window.__b64 };
      else if (name === 'xlsx_inspect') payload = XLSX_INFO;
      else if (name === 'xlsx_read') payload = XLSX_DATA;
      else if (name === 'pptx_inspect') payload = PPTX_INFO;
      else if (name === 'pptx_read') payload = PPTX_DATA;
      else if (name === 'pdf_inspect') payload = PDF_INFO;
      else if (name === 'pdf_extract_text') payload = PDF_TEXT;
      else if (name === 'pdf_read_binary') payload = { file: '.', size: 1, base64: window.__b64 };
      else if (name === 'pptx_replace') payload = { file: '.', hits: 2, parts: [{ part: 'ppt/slides/slide1.xml', hits: 2 }] };
      else if (name === 'xlsx_replace') payload = { file: '.', hits: 2, scanned: 12, skippedFormulas: 1, sheets: [{ sheet: XLSX_DATA ? XLSX_DATA.sheet : 'S', hits: 2 }] };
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
          setTimeout(function () {
            document.getElementById('find').value = '上海';
            document.getElementById('replace').value = '上海 ABC';
            document.getElementById('find').dispatchEvent(new Event('input'));
            setTimeout(function () {
              document.getElementById('dry').click();
              setTimeout(function () {
                var ok = document.getElementById('confirm-ok');
                if (ok) ok.click();
              }, 150);
            }, 500);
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
const port = 9200 + Math.floor(Math.random() * 400);

const child = spawn(chromePath, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`,
  '--allow-file-access-from-files', '--no-first-run', '--window-size=1000,1400',
  'file:///' + file.replace(/\\/g, '/'),
], { stdio: 'ignore' });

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
  kind: ${JSON.stringify(kind)},
  status: (document.getElementById('status') || {}).textContent,
  note: (document.getElementById('render-note') || {}).textContent,
  renderVisible: !document.getElementById('render-host').hidden,
  gridVisible: !document.getElementById('grid-host').hidden,
  sections: document.getElementById('render-host').querySelectorAll('section').length,
  tables: document.getElementById('render-host').querySelectorAll('table').length,
  images: document.getElementById('render-host').querySelectorAll('img').length,
  marks: document.querySelectorAll('mark.crane-hit').length,
  gridRows: document.getElementById('grid-host').querySelectorAll('tbody tr').length,
  gridCols: document.getElementById('grid-host').querySelectorAll('thead th').length,
  gridHitCells: document.getElementById('grid-host').querySelectorAll('td.hit').length,
  gridFormulaCells: document.getElementById('grid-host').querySelectorAll('td.formula').length,
  slideCards: document.getElementById('grid-host').querySelectorAll('.slide-card').length,
  slideHitCards: document.getElementById('grid-host').querySelectorAll('.slide-card.hit').length,
  slideText: (document.getElementById('grid-host').textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140),
  pdfCanvases: document.getElementById('render-host').querySelectorAll('canvas.pdf-page').length,
  pdfTextCards: document.getElementById('render-host').querySelectorAll('.pdf-text .slide-card').length,
  pdfToolsVisible: !document.getElementById('pdf-tools-card').hidden,
  textTabBody: (document.getElementById('preview-body').textContent || '').length,
  resultRows: document.querySelectorAll('#result tbody tr').length,
  steps: (window.__craneOfficeDebug || {}).steps,
})`;

const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
console.log('RESULT=' + (res.result?.result?.value ?? JSON.stringify(res.result)));
if (logs.length) console.log('CONSOLE:\n' + logs.slice(-10).join('\n'));

if (shot) {
  await send('Page.enable');
  const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  await fs.writeFile(shot, Buffer.from(image.result.data, 'base64'));
  console.log('SHOT=' + shot);
}

ws.close();
child.kill();
process.exit(0);

