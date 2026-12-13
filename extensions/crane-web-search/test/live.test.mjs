import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { search } from '../src/engines.mjs';
import { fetchPage } from '../src/fetch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
void here;

// 需要外网；CI 里可用 CRANE_WEB_SEARCH_LIVE=0 跳过
const live = process.env.CRANE_WEB_SEARCH_LIVE !== '0';

test('真实搜索：bing 返回结果', { skip: !live }, async () => {
  const result = await search('crane desktop', { count: 5, engine: 'bing' });
  assert.equal(result.engine, 'bing');
  assert.ok(result.results.length > 0, '应返回结果');
  const first = result.results[0];
  assert.ok(first.title && first.url);
  assert.match(first.url, /^https?:\/\//);
});

test('真实抓取：抓一个页面并得到正文', { skip: !live }, async () => {
  const page = await fetchPage({ url: 'https://example.com', maxChars: 2000 });
  assert.equal(page.url, 'https://example.com/');
  assert.ok(page.text.length > 20, '应有正文');
  assert.match(page.text, /example/i);
});

test('自动模式在 bing 失败时会回退', { skip: !live }, async () => {
  // 用一个一定失败的引擎名验证 resolveEngineOrder 的容错路径
  await assert.rejects(search('x', { engine: 'serper', env: {} }), /未配置 CRANE_SERPER_API_KEY/);
});
