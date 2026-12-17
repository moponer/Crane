#!/usr/bin/env node
/**
 * Crane 应用 HTML → 独立可执行文件（P1）。
 *
 *   node scripts/pack-app-exe.mjs <app.html> [--out <exe>] [--icon <ico>] [--name <名称>] [--template <exe>]
 *
 * 原理：把 app.html 作为 PE 资源 `CRANEAPP`（name=`APP`, lang=0x0409）注入预编译的
 * `crane-app-host.exe` 模板，同时更新图标与版本信息。不重新编译 Rust，秒级产出。
 * 运行时（crane-app-host）没有命令行参数时会读取自己 exe 里的这个资源。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ResEdit from '../apps/node_modules/resedit/dist/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fail(msg) {
  console.error(`[pack-app-exe] ERROR: ${msg}`);
  process.exit(1);
}
function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? path.resolve(process.argv[i + 1]) : null;
}
function argString(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const htmlArg = process.argv[2];
if (!htmlArg || htmlArg.startsWith('--')) {
  fail('用法: node scripts/pack-app-exe.mjs <app.html> [--out <exe>] [--icon <ico>] [--name <名称>] [--template <exe>]');
}
const htmlPath = path.resolve(htmlArg);
if (!fs.existsSync(htmlPath)) fail(`应用 HTML 不存在: ${htmlPath}`);
const html = fs.readFileSync(htmlPath);

// 从 JSON-LD 取应用名（与运行时窗口标题一致）
let appName = path.basename(htmlPath, path.extname(htmlPath));
const label = 'application/ld+json';
const text = html.toString('utf8');
const pos = text.indexOf(label);
if (pos >= 0) {
  const start = text.indexOf('>', pos);
  const end = start >= 0 ? text.indexOf('</script>', start) : -1;
  if (start >= 0 && end > start) {
    try {
      const meta = JSON.parse(text.slice(start + 1, end));
      if (typeof meta.name === 'string' && meta.name.trim()) appName = meta.name.trim();
    } catch {
      /* 忽略 JSON-LD 解析失败，退回文件名 */
    }
  }
}
const nameOverride = argString('--name');
if (nameOverride && nameOverride.trim()) appName = nameOverride.trim();

const safeName = appName.replace(/[\\/:*?"<>|]/g, '_').trim() || 'crane-app';
const templatePath = argValue('--template') || path.join(ROOT, 'target', 'release', 'crane-app-host.exe');
if (!fs.existsSync(templatePath)) {
  fail(`找不到运行时模板 ${templatePath}；请先运行 cargo build --release -p crane-app-host`);
}

let outPath = argValue('--out');
if (!outPath) {
  outPath = path.join(ROOT, '.crane-app-build', safeName, `${safeName}.exe`);
}
if (!outPath.toLowerCase().endsWith('.exe')) outPath += '.exe';

// 默认图标：Crane 桌面端图标（可用 --icon 覆盖）
let iconPath = argValue('--icon');
if (!iconPath) {
  const fallback = path.join(ROOT, 'apps', 'desktop', 'src', 'images', 'icon.ico');
  if (fs.existsSync(fallback)) iconPath = fallback;
}
if (iconPath && !fs.existsSync(iconPath)) fail(`图标文件不存在: ${iconPath}`);

const exe = ResEdit.NtExecutable.from(fs.readFileSync(templatePath));
const res = ResEdit.NtExecutableResource.from(exe);

// 1) 应用负载：自定义资源类型 CRANEAPP / 名称 APP / 语言 en-US
const payload = html.buffer.slice(html.byteOffset, html.byteOffset + html.byteLength);
res.entries = res.entries.filter((e) => !(e.type === 'CRANEAPP' && e.id === 'APP'));
res.entries.push({
  type: 'CRANEAPP',
  id: 'APP',
  lang: 0x0409,
  codepage: 0,
  bin: payload,
});

// 2) 图标
if (iconPath) {
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath));
  const icons = iconFile.icons.map((item) => item.data);
  const existing = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = existing.length ? existing[0].id : 1;
  const groupLang = existing.length ? existing[0].lang : 0x0409;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, groupLang, icons);
}

// 3) 版本信息
res.entries = res.entries.filter((e) => e.type !== 16);
const version = ResEdit.Resource.VersionInfo.create({
  lang: 0x0409,
  fixedInfo: {
    fileVersionMS: 1 << 16,
    fileVersionLS: 0,
    productVersionMS: 1 << 16,
    productVersionLS: 0,
  },
  strings: [
    {
      lang: 0x0409,
      codepage: 1200,
      values: {
        FileDescription: appName,
        ProductName: 'Crane 应用',
        FileVersion: '1.0.0.0',
        ProductVersion: '1.0.0.0',
        OriginalFilename: path.basename(outPath),
      },
    },
  ],
});
res.entries.push(version.generateResource());

res.outputResource(exe);
const outBytes = Buffer.from(exe.generate());
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, outBytes);

const inMb = (n) => (n / 1048576).toFixed(2) + ' MB';
console.log(`[pack-app-exe] 应用: ${appName}`);
console.log(`[pack-app-exe] 模板: ${templatePath} (${inMb(fs.statSync(templatePath).size)})`);
console.log(`[pack-app-exe] 负载: ${htmlPath} (${inMb(html.length)})`);
console.log(`[pack-app-exe] 输出: ${outPath} (${inMb(outBytes.length)})`);
