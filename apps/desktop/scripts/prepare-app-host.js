#!/usr/bin/env node
/**
 * 准备「导出为独立应用（exe）」所需的运行时资源，随 electron-forge extraResource 打包：
 *  - root/target/release/crane-app-host.exe + crane-app-pack.exe → src/bin/（→ resources/bin）
 * 桌面端导出时直接调用这两个 exe（不依赖 Node / resedit）。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DESKTOP_DIR = path.resolve(__dirname, '..');
const ROOT = path.resolve(DESKTOP_DIR, '..', '..');

function log(msg) {
  console.log(`[prepare-app-host] ${msg}`);
}
function fail(msg) {
  console.error(`[prepare-app-host] ERROR: ${msg}`);
  process.exit(1);
}

const bins = ['crane-app-host.exe', 'crane-app-pack.exe'];
const missing = bins.filter((name) => !fs.existsSync(path.join(ROOT, 'target', 'release', name)));
if (missing.length) {
  log(`缺少 ${missing.join(', ')}，尝试 cargo build --release -p crane-app-host …`);
  const build = spawnSync('cargo', ['build', '--release', '-p', 'crane-app-host'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (build.error || build.status !== 0) {
    fail('构建 crane-app-host 失败。请先手动运行: cargo build --release -p crane-app-host');
  }
}

const binDir = path.join(DESKTOP_DIR, 'src', 'bin');
fs.mkdirSync(binDir, { recursive: true });
for (const name of bins) {
  const src = path.join(ROOT, 'target', 'release', name);
  if (!fs.existsSync(src)) fail(`未生成 ${src}`);
  fs.copyFileSync(src, path.join(binDir, name));
  log(`已复制 ${name} → src/bin/`);
}
