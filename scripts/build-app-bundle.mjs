#!/usr/bin/env node
/**
 * Crane 应用 → 独立单 exe（精简 Electron 运行时，路线 2）。
 *
 *   node scripts/build-app-bundle.mjs extensions/crane-notify [--splash path] [--out file.exe]
 *
 * 流程：
 *  1. 用 build-app-exe.mjs 把应用打成内置 MCP server exe（sidecar）。
 *  2. 组装 app-runtime（通用 Electron 壳）+ 该应用的 UI + sidecar。
 *  3. electron-builder portable → 单个自解压 exe，双击即开应用自己的窗口。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function log(m) { console.log(`[build-app-bundle] ${m}`); }
function fail(m) { console.error(`[build-app-bundle] ERROR: ${m}`); process.exit(1); }

const appDirArg = process.argv[2];
if (!appDirArg) fail('用法: node scripts/build-app-bundle.mjs <app-dir> [--splash <img>] [--out <exe>]');
const appDir = path.resolve(appDirArg);
if (!fs.existsSync(appDir)) fail(`应用目录不存在: ${appDir}`);

const splashIdx = process.argv.indexOf('--splash');
const splashFile = splashIdx >= 0 ? path.resolve(process.argv[splashIdx + 1]) : null;
const outIdx = process.argv.indexOf('--out');
const outFile = outIdx >= 0 ? path.resolve(process.argv[outIdx + 1]) : null;

const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
const appName = pkg.name || path.basename(appDir);
const safeName = appName.replace(/^@/, '').replace(/[/\\]/g, '-');

// 1) 找应用 UI 入口
function findUiHtml() {
  const candidates = [
    pkg.crane?.uiHtml && path.join(appDir, pkg.crane.uiHtml),
    path.join(appDir, 'ui', 'index.html'),
    path.join(appDir, 'ui', 'settings.html'),
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  const uiDir = path.join(appDir, 'ui');
  if (fs.existsSync(uiDir)) {
    const html = fs.readdirSync(uiDir).find((f) => f.endsWith('.html'));
    if (html) return path.join(uiDir, html);
  }
  return null;
}
const uiHtmlPath = findUiHtml();
if (!uiHtmlPath) fail('未找到应用 UI 入口（ui/index.html 或 ui/*.html）');

// 强制标题栏约定：应用 UI 必须自带标题栏（元素带 data-crane-titlebar），
// 或在 package.json 显式声明 crane.titleBar:"host" 改用壳自带标题栏。二者皆无 → 报错。
const uiHtml = fs.readFileSync(uiHtmlPath, 'utf8');
const hasTitleBarMarker = /data-crane-titlebar/.test(uiHtml);
const declaredTitleBar = pkg.crane?.titleBar;
let titleBarMode;
if (declaredTitleBar === 'host') {
  titleBarMode = 'host';
} else if (declaredTitleBar === 'app') {
  if (!hasTitleBarMarker) {
    fail(
      '应用声明了 crane.titleBar:"app" 但 UI 里没有标题栏：请在 UI 顶部加入带 data-crane-titlebar 的元素。'
    );
  }
  titleBarMode = 'app';
} else if (hasTitleBarMarker) {
  titleBarMode = 'app';
} else {
  fail(
    [
      '应用界面缺少标题栏。二选一：',
      '  A) 在 UI 顶部加一个标题栏元素，例如 <header data-crane-titlebar>应用名</header>（推荐，应用自带标题栏）；',
      '  B) 在 package.json 设 "crane": { "titleBar": "host" } 使用壳自带的标题栏（应用名+窗口控制）。',
    ].join('\n')
  );
}
log(`标题栏模式: ${titleBarMode}（${hasTitleBarMarker ? 'UI 含标题栏标记' : '使用壳标题栏'}）`);

// 2) 构建内置 MCP server exe（sidecar）
log(`构建应用服务器 exe: ${appName}`);
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-app-exe.mjs'), appDir], {
  stdio: 'inherit',
});
const serverExe = path.join(ROOT, '.crane-app-build', safeName, 'server', `${safeName}.exe`);
if (!fs.existsSync(serverExe)) fail(`未生成应用服务器 exe: ${serverExe}`);

// 3) 组装 staging
const staging = path.join(ROOT, '.crane-app-build', safeName, 'bundle');
const resources = path.join(staging, 'resources');
fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(resources, { recursive: true });

const runtimeDir = path.join(ROOT, 'apps', 'app-runtime');
for (const f of ['main.js', 'preload.js', 'package.json']) {
  fs.copyFileSync(path.join(runtimeDir, f), path.join(staging, f));
}
fs.cpSync(path.join(runtimeDir, 'renderer'), path.join(staging, 'renderer'), { recursive: true });

fs.copyFileSync(serverExe, path.join(resources, 'app-server.exe'));
fs.copyFileSync(uiHtmlPath, path.join(resources, 'ui.html'));

const iconSrc = path.join(ROOT, 'apps', 'desktop', 'src', 'images', 'icon.png');
if (fs.existsSync(iconSrc)) fs.copyFileSync(iconSrc, path.join(resources, 'icon.png'));

let splash = null;
if (splashFile) {
  if (!fs.existsSync(splashFile)) fail(`splash 文件不存在: ${splashFile}`);
  const ext = path.extname(splashFile).slice(1).toLowerCase() || 'png';
  const mime = ext === 'svg' ? 'svg+xml' : ext === 'jpg' ? 'jpeg' : ext;
  splash = `data:image/${mime};base64,${fs.readFileSync(splashFile).toString('base64')}`;
}

const manifest = {
  appName,
  uiHtml: 'ui.html',
  width: pkg.crane?.width ?? 920,
  height: pkg.crane?.height ?? 700,
  resizable: pkg.crane?.resizable ?? true,
  titleBar: titleBarMode,
  splash,
};
fs.writeFileSync(path.join(resources, 'manifest.json'), JSON.stringify(manifest, null, 2));

// 4) electron-builder 配置
function findElectronDir() {
  const candidates = [
    path.join(ROOT, 'apps', 'node_modules', 'electron'),
    path.join(ROOT, 'apps', 'desktop', 'node_modules', 'electron'),
    path.join(ROOT, 'node_modules', 'electron'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'dist'))) {
      return dir;
    }
  }
  return null;
}
const electronDir = findElectronDir();
if (!electronDir) fail('找不到 electron（apps/node_modules/electron）');
const desktopElectronPkg = JSON.parse(
  fs.readFileSync(path.join(electronDir, 'package.json'), 'utf8')
);
const electronDist = path.join(electronDir, 'dist');

const outDir = path.join(staging, 'out');
const configPath = path.join(staging, 'electron-builder.yml');
const config = `appId: dev.crane.app.${safeName}
productName: ${appName}
directories:
  app: ${JSON.stringify(staging)}
  output: ${JSON.stringify(outDir)}
  buildResources: ${JSON.stringify(resources)}
files:
  - main.js
  - preload.js
  - renderer/**/*
  - package.json
extraResources:
  - from: ${JSON.stringify(resources)}
    to: .
    filter:
      - "**/*"
win:
  target:
    - portable
  icon: ${JSON.stringify(path.join(resources, 'icon.png'))}
portable:
  artifactName: "${safeName}.exe"
electronDist: ${JSON.stringify(electronDist)}
electronVersion: ${desktopElectronPkg.version}
asar: true
`;
fs.writeFileSync(configPath, config);

// 5) 运行 electron-builder（用 node 跑其 CLI JS，避免 Windows .cmd 的 EINVAL）
function findElectronBuilderCli() {
  const candidates = [
    path.join(ROOT, 'apps', 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js'),
    path.join(ROOT, 'apps', 'desktop', 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js'),
    path.join(ROOT, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js'),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}
const ebCli = findElectronBuilderCli();
if (!ebCli) fail('找不到 electron-builder CLI');

log(`electron-builder portable ...`);
try {
  execFileSync(process.execPath, [ebCli, '--win', 'portable', '--config', configPath, '--publish', 'never'], {
    stdio: 'inherit',
    cwd: staging,
  });
} catch (e) {
  fail(`electron-builder 失败: ${e.message}`);
}

const built = fs.readdirSync(outDir).find((f) => f.toLowerCase().endsWith('.exe'));
if (!built) fail('未找到打包产物 exe');
const builtPath = path.join(outDir, built);
if (outFile) fs.copyFileSync(builtPath, outFile);
const finalPath = outFile || builtPath;
const sizeMb = (fs.statSync(finalPath).size / (1024 * 1024)).toFixed(1);
log(`✅ 独立单 exe: ${finalPath} (${sizeMb} MB)`);
