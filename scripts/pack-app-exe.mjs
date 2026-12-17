#!/usr/bin/env node
/**
 * Crane 应用 HTML → 独立可执行文件。
 *
 *   node scripts/pack-app-exe.mjs <app.html> [--out <exe>] [--icon <ico>] [--name <名称>] [--template <exe>]
 *
 * 实际打包由 Rust 小工具 `crane-app-pack` 完成（Win32 UpdateResourceW）：把 HTML 作为
 * PE 资源 `CRANEAPP/APP` 注入预编译的 `crane-app-host.exe` 模板，同时写入图标与版本信息。
 * 不重新编译 Rust，秒级产出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
  fail(
    '用法: node scripts/pack-app-exe.mjs <app.html> [--out <exe>] [--icon <ico>] [--name <名称>] [--template <exe>]'
  );
}
const htmlPath = path.resolve(htmlArg);
if (!fs.existsSync(htmlPath)) fail(`应用 HTML 不存在: ${htmlPath}`);

const packerExe = process.env.CRANE_APP_PACK || path.join(ROOT, 'target', 'release', 'crane-app-pack.exe');
if (!fs.existsSync(packerExe)) {
  fail(`找不到打包器 ${packerExe}；请先运行 cargo build --release -p crane-app-host`);
}

const templatePath = argValue('--template') || path.join(ROOT, 'target', 'release', 'crane-app-host.exe');
if (!fs.existsSync(templatePath)) {
  fail(`找不到运行时模板 ${templatePath}；请先运行 cargo build --release -p crane-app-host`);
}

// 从 JSON-LD 取应用名（与运行时窗口标题一致），--name 可覆盖
let appName = path.basename(htmlPath, path.extname(htmlPath));
const text = fs.readFileSync(htmlPath, 'utf8');
const pos = text.indexOf('application/ld+json');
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

let outPath = argValue('--out');
if (!outPath) {
  outPath = path.join(ROOT, '.crane-app-build', safeName, `${safeName}.exe`);
}
if (!outPath.toLowerCase().endsWith('.exe')) outPath += '.exe';

let iconPath = argValue('--icon');
if (!iconPath) {
  const fallback = path.join(ROOT, 'apps', 'desktop', 'src', 'images', 'icon.ico');
  if (fs.existsSync(fallback)) iconPath = fallback;
}
if (iconPath && !fs.existsSync(iconPath)) fail(`图标文件不存在: ${iconPath}`);

const args = [htmlPath, '--out', outPath, '--template', templatePath, '--name', safeName];
if (iconPath) args.push('--icon', iconPath);

const run = spawnSync(packerExe, args, { stdio: 'inherit' });
if (run.error) fail(`无法启动打包器: ${run.error.message}`);
if (run.status !== 0) fail(`打包器退出码 ${run.status}`);

const outSize = fs.statSync(outPath).size;
const inMb = (n) => (n / 1048576).toFixed(2) + ' MB';
console.log(`[pack-app-exe] 应用: ${appName}`);
console.log(`[pack-app-exe] 输出: ${outPath} (${inMb(outSize)})`);
