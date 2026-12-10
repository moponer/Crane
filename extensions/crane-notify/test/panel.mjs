// 临时自测脚本：验证 crane-notify 的 MCP Apps 面板资源与 app-only 工具
// 用完即删（不进仓库）
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const failures = [];
function check(name, cond, extra) {
  if (cond) {
    console.log(`PASS  ${name}`);
  } else {
    console.log(`FAIL  ${name}${extra ? ` :: ${extra}` : ''}`);
    failures.push(name);
  }
}

const tmp = await mkdtemp(path.join(tmpdir(), 'crane-notify-selftest-'));
const configPath = path.join(tmp, 'notify.json');

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.resolve('src/server.mjs')],
  env: { ...process.env, CRANE_NOTIFY_CONFIG: configPath, CRANE_NOTIFY_CHANNELS: '' },
  stderr: 'pipe',
});

const client = new Client({ name: 'crane-notify-selftest', version: '0.0.0' }, { capabilities: {} });
await client.connect(transport);

try {
  // 1) resources/list
  const resList = await client.listResources();
  const uiRes = (resList.resources || []).find((r) => r.uri === 'ui://crane-notify/settings');
  check('resources/list 含 ui://crane-notify/settings', Boolean(uiRes), JSON.stringify(resList.resources?.map((r) => r.uri)));
  check('ui 资源 mimeType = text/html;profile=mcp-app', uiRes?.mimeType === 'text/html;profile=mcp-app', uiRes?.mimeType);
  check('ui 资源带 title', typeof uiRes?.title === 'string' && uiRes.title.length > 0, uiRes?.title);

  // 2) resources/read
  const read = await client.readResource({ uri: 'ui://crane-notify/settings' });
  const content = read.contents?.[0];
  const html = content?.text ?? '';
  check('resources/read 返回 text/html;profile=mcp-app', content?.mimeType === 'text/html;profile=mcp-app', content?.mimeType);
  check('返回 HTML 长度 > 1000', html.length > 1000, `len=${html.length}`);
  check('HTML 含 guest 握手 protocolVersion', html.includes('2025-11-21'));
  check('HTML 不含外部 script src', !/<script[^>]+src=/i.test(html), '发现外部脚本引用');
  check('_meta.ui.prefersBorder 存在', content?._meta?.ui?.prefersBorder === true, JSON.stringify(content?._meta));

  // 3) tools/list
  const tools = (await client.listTools()).tools || [];
  for (const name of ['notify_config_read', 'notify_config_write', 'notify_config_test']) {
    const t = tools.find((x) => x.name === name);
    check(`tools/list 含 ${name}`, Boolean(t), tools.map((x) => x.name).join(','));
    const vis = t?._meta?.ui?.visibility;
    check(`${name} visibility = ['app']`, Array.isArray(vis) && vis.length === 1 && vis[0] === 'app', JSON.stringify(vis));
  }
  const existingTools = ['list_channels', 'send_text', 'notify_broadcast', 'notify_task_done'].filter((n) => tools.some((t) => t.name === n));
  check('原有工具仍在 tools/list', existingTools.length === 4, `found=${existingTools.join(',')}`);

  // 4) 写 → 读 往返
  const writeRes = await client.callTool({
    name: 'notify_config_write',
    arguments: {
      channels: {
        ops: { type: 'webhook', webhook: 'http://127.0.0.1:9/fake', headers: { 'X-Test': '1' }, timeout_ms: 3000 },
        team: { type: 'slack', webhook: 'https://hooks.slack.com/services/AAA/BBB/CCC' },
      },
      defaults: ['ops'],
    },
  });
  const writePayload = JSON.parse(writeRes.content?.[0]?.text ?? '{}');
  check('notify_config_write 返回 ok', writePayload.ok === true, JSON.stringify(writePayload));

  const onDisk = JSON.parse(await readFile(configPath, 'utf8'));
  check('落盘文件 channels.ops.type=webhook', onDisk.channels?.ops?.type === 'webhook', JSON.stringify(onDisk.channels?.ops));
  check('落盘文件不含 name 字段（已被 sanitize）', !('name' in (onDisk.channels?.ops ?? {})), JSON.stringify(onDisk.channels?.ops));
  check('落盘 defaults = ["ops"]', JSON.stringify(onDisk.defaults) === '["ops"]', JSON.stringify(onDisk.defaults));

  const readRes = await client.callTool({ name: 'notify_config_read', arguments: {} });
  const readPayload = JSON.parse(readRes.content?.[0]?.text ?? '{}');
  check('notify_config_read 报 exists=true', readPayload.exists === true, JSON.stringify(readPayload.exists));
  check('notify_config_read 回读两个渠道', Object.keys(readPayload.channels ?? {}).length === 2, Object.keys(readPayload.channels ?? {}).join(','));
  check('notify_config_read env_override=false', readPayload.env_override === false, String(readPayload.env_override));

  // 5) 测试发送：指向不可达端口，断言给出明确网络错误而不是崩溃
  const testRes = await client.callTool({
    name: 'notify_config_test',
    arguments: { channel: { type: 'webhook', webhook: 'http://127.0.0.1:9/fake', timeout_ms: 2000 }, text: 'selftest' },
  });
  const testPayload = JSON.parse(testRes.content?.[0]?.text ?? '{}');
  check('notify_config_test 返回 ok=false + 错误信息', testPayload.ok === false && Boolean(testPayload.error), JSON.stringify(testPayload));

  // 6) 测试发送：缺 webhook 的非 telegram 渠道应报错
  const bad = await client.callTool({
    name: 'notify_config_test',
    arguments: { channel: { type: 'slack' } },
  });
  const badText = bad.content?.[0]?.text ?? '';
  const badPayload = (() => { try { return JSON.parse(badText); } catch { return {}; } })();
  check(
    'notify_config_test 缺 webhook 时返回结构化错误',
    badPayload.ok === false && /missing webhook/i.test(badPayload.error ?? ''),
    badText.slice(0, 160)
  );
} finally {
  await client.close().catch(() => {});
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
}

console.log(failures.length === 0 ? '\nALL PASS' : `\n${failures.length} FAILED: ${failures.join('; ')}`);
process.exit(failures.length === 0 ? 0 : 1);
