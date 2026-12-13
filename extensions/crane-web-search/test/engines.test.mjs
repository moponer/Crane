import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ENGINES,
  looksBlocked,
  parseBingRss,
  parseDuckDuckGoHtml,
  resolveEngineOrder,
  stripTags,
} from '../src/engines.mjs';
import { assertFetchable, extractTitle, htmlToText } from '../src/fetch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, 'fixtures');

test('解析真实 Bing RSS 响应', async () => {
  const xml = await fs.readFile(path.join(fixtures, 'bing-rss.xml'), 'utf8');
  const results = parseBingRss(xml);
  assert.equal(results.length, 3);
  for (const item of results) {
    assert.ok(item.title.length > 0, '标题不应为空');
    assert.match(item.url, /^https?:\/\//, 'URL 应完整');
    assert.ok(item.snippet.length > 0, '摘要不应为空');
  }
  // 实体应被解码
  assert.ok(results.some((item) => item.title.includes('&') === false), '标题里不应残留 &amp;');
});

test('解析 DuckDuckGo 结果并还原跳转链接', () => {
  const html = `
    <div class="result">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1">示例标题</a>
      <a class="result__snippet">这是摘要 &amp; 更多</a>
    </div>
    <div class="result">
      <a rel="nofollow" class="result__a" href="https://direct.example.org/page">第二个</a>
      <a class="result__snippet">第二段摘要</a>
    </div>`;
  const results = parseDuckDuckGoHtml(html);
  assert.equal(results.length, 2);
  assert.equal(results[0].url, 'https://example.com/a?b=1');
  assert.equal(results[0].snippet, '这是摘要 & 更多');
  assert.equal(results[1].url, 'https://direct.example.org/page');
});

test('识别反爬拦截页', () => {
  assert.equal(looksBlocked('<html>unusual traffic detected</html>'), true);
  assert.equal(looksBlocked('<div class="result__a">正常结果</div>'), false);
});

test('stripTags 去标签并解码实体', () => {
  assert.equal(stripTags('<b>a</b> &amp; <i>b</i>'), 'a & b');
});

test('引擎顺序：显式 > 环境变量 > 默认', () => {
  assert.deepEqual(resolveEngineOrder('duckduckgo', {}), ['duckduckgo']);
  assert.deepEqual(resolveEngineOrder('auto', { CRANE_WEB_SEARCH_ENGINE: 'brave' }), ['brave']);
  assert.deepEqual(resolveEngineOrder(undefined, {}), ['bing', 'duckduckgo']);
  assert.equal(ENGINES.length, 4);
});

test('web_fetch 拒绝非 http(s) 与内网地址', () => {
  assert.throws(() => assertFetchable('file:///etc/passwd'), /只允许 http\/https/);
  assert.throws(() => assertFetchable('ftp://example.com'), /只允许 http\/https/);
  assert.throws(() => assertFetchable('http://localhost:8080/x'), /内网\/本机/);
  assert.throws(() => assertFetchable('http://127.0.0.1/'), /内网\/本机/);
  assert.throws(() => assertFetchable('http://192.168.1.1/'), /内网\/本机/);
  assert.throws(() => assertFetchable('http://10.0.0.5/'), /内网\/本机/);
  assert.throws(() => assertFetchable('http://169.254.169.254/latest/meta-data'), /内网\/本机/);
  assert.equal(assertFetchable('https://example.com/a'), 'https://example.com/a');
});

test('htmlToText 保留结构与链接', () => {
  const html = `
    <html><head><title>测试页 &amp; 标题</title><style>body{}</style></head>
    <body>
      <h1>大标题</h1>
      <p>第一段 <a href="https://example.com/x">链接</a> 结束。</p>
      <ul><li>要点一</li><li>要点二</li></ul>
      <script>var a = 1;</script>
    </body></html>`;
  const text = htmlToText(html);
  assert.match(text, /# 大标题/);
  assert.match(text, /- 要点一/);
  assert.match(text, /\[链接\]\(https:\/\/example\.com\/x\)/);
  assert.doesNotMatch(text, /var a = 1/, '脚本应被剔除');
  assert.doesNotMatch(text, /body\{\}/, '样式应被剔除');
  assert.equal(extractTitle(html), '测试页 & 标题');
});
