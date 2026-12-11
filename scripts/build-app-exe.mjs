#!/usr/bin/env node
/**
 * Crane 应用单 exe 打包器（方案 A）。
 *
 * 把一个 Crane 应用（MCP 扩展：MCP server + UI 资源）打包成**单个可执行文件**：
 *   node scripts/build-app-exe.mjs extensions/crane-notify
 * 产物默认在 <app>/dist/<name>.exe，可被 Crane 作为外部 MCP 服务器加载
 * （command 指向该 exe），UI 资源随 exe 内嵌、运行期释放到临时目录。
 *
 * 原理：
 *  1. 把应用源码里 `new URL('<rel>', import.meta.url)` 形式的本地资源读取，
 *     改写为运行期从内嵌资源释放并返回 file: URL —— 这样单文件也能读到 ui/*.html。
 *  2. 用 `bun build --compile` 把改写后的入口连同 npm 依赖（如 MCP SDK）
 *     一起编译成单文件 exe（自带 Bun 运行时，无需目标机装 Node）。
 *
 * 仅处理 `new URL(rel, import.meta.url)` 这一种资源引用方式（Crane 应用约定）；
 * 其它读取方式请改为该约定或在应用里用内嵌常量。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SOURCE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.crane-build', 'test']);

function log(msg) {
  console.log(`[build-app-exe] ${msg}`);
}
function fail(msg) {
  console.error(`[build-app-exe] ERROR: ${msg}`);
  process.exit(1);
}

/** 解析 bun 可执行文件：Windows 上 npm 的 bun 只有 .ps1 垫片，需找到真正的 bun.exe。 */
function resolveBun() {
  const explicit = process.env.CRANE_BUN_PATH || process.env.BUN_BIN;
  if (explicit && fs.existsSync(explicit)) return explicit;
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const candidates = [
    path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'bun', 'bin', 'bun.exe'),
    path.join(home, '.bun', 'bin', 'bun.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'bun', 'bun.exe'),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return 'bun';
}
const BUN_BIN = resolveBun();

const appDirArg = process.argv[2];
if (!appDirArg) fail('用法: node scripts/build-app-exe.mjs <app-dir> [--out <file>] [--target <bun-target>]');
const appDir = path.resolve(appDirArg);
if (!fs.existsSync(appDir)) fail(`应用目录不存在: ${appDir}`);

const outFlagIdx = process.argv.indexOf('--out');
const targetFlagIdx = process.argv.indexOf('--target');
const target = targetFlagIdx >= 0 ? process.argv[targetFlagIdx + 1] : undefined;

const pkgPath = path.join(appDir, 'package.json');
if (!fs.existsSync(pkgPath)) fail(`缺少 package.json: ${pkgPath}`);
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const appName = pkg.name || path.basename(appDir);
const entryRel = pkg.bin
  ? typeof pkg.bin === 'string'
    ? pkg.bin
    : Object.values(pkg.bin)[0]
  : pkg.main;
if (!entryRel) fail('package.json 缺少 main 或 bin 入口');

// 收集应用源码文件（不含 node_modules/test/dist）。
function collectSourceFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collectSourceFiles(path.join(dir, entry.name), acc);
    } else if (SOURCE_EXTS.has(path.extname(entry.name))) {
      acc.push(path.join(dir, entry.name));
    }
  }
  return acc;
}

// 匹配 new URL('<rel>', import.meta.url)
const URL_PATTERN = /new URL\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url\s*\)/g;

const buildDir = path.join(appDir, '.crane-build');
fs.rmSync(buildDir, { recursive: true, force: true });
fs.mkdirSync(buildDir, { recursive: true });

// 1) 复制应用源码到 build 目录（保留相对结构），并收集内嵌资源。
const assets = new Map(); // key(相对应用的规范路径) -> base64
let patchedFiles = 0;

function relImport(fromFile, toFile) {
  let rel = path.relative(path.dirname(fromFile), toFile).replace(/\\/g, '/');
  if (!rel.startsWith('.')) rel = './' + rel;
  return rel;
}

for (const srcFile of collectSourceFiles(appDir)) {
  const relToApp = path.relative(appDir, srcFile);
  const destFile = path.join(buildDir, relToApp);
  fs.mkdirSync(path.dirname(destFile), { recursive: true });

  let code = fs.readFileSync(srcFile, 'utf8');
  let replacedAny = false;
  code = code.replace(URL_PATTERN, (_m, _q, relAsset) => {
    const abs = path.resolve(path.dirname(srcFile), relAsset);
    if (!fs.existsSync(abs)) {
      log(`警告: ${relToApp} 引用的资源不存在，跳过内嵌: ${relAsset}`);
      return _m;
    }
    const key = path.relative(appDir, abs).replace(/\\/g, '/');
    if (!assets.has(key)) {
      assets.set(key, fs.readFileSync(abs).toString('base64'));
    }
    replacedAny = true;
    return `__craneAssetUrl(${JSON.stringify(key)})`;
  });

  if (replacedAny) {
    const importPath = relImport(destFile, path.join(buildDir, '__crane_assets__.mjs'));
    const importLine = `import { __craneAssetUrl } from ${JSON.stringify(importPath)};\n`;
    // 保留 shebang 在最前，import 插到其后。
    const shebang = code.match(/^#![^\n]*\n/);
    code = shebang ? shebang[0] + importLine + code.slice(shebang[0].length) : importLine + code;
    patchedFiles += 1;
  }
  fs.writeFileSync(destFile, code, 'utf8');
}

if (assets.size === 0) {
  log('未发现 new URL(rel, import.meta.url) 资源引用；将不内嵌额外资源。');
}

// 2) 生成内嵌资源模块（Base64 → 运行期释放到临时目录 → 返回 file: URL）。
const assetEntries = [...assets.entries()]
  .map(([key, b64]) => `  ${JSON.stringify(key)}: ${JSON.stringify(b64)},`)
  .join('\n');
const hash = createHash('sha256')
  .update([...assets.entries()].map(([k, v]) => `${k}:${v}`).join('|'))
  .digest('hex')
  .slice(0, 12);

const assetsModule = `// 自动生成：内嵌资源，运行期释放到临时目录。
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const EMBEDDED = {
${assetEntries}
};
const ROOT = join(tmpdir(), 'crane-app-${hash}');

export function __craneAssetUrl(rel) {
  const b64 = EMBEDDED[rel];
  if (b64 === undefined) {
    throw new Error('[crane-app] 未内嵌的资源: ' + rel);
  }
  const target = join(ROOT, rel);
  if (!existsSync(target)) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, Buffer.from(b64, 'base64'));
  }
  return pathToFileURL(target);
}
`;
fs.writeFileSync(path.join(buildDir, '__crane_assets__.mjs'), assetsModule, 'utf8');

// 3) bun build --compile 生成单 exe。
const entryAbs = path.join(buildDir, entryRel);
if (!fs.existsSync(entryAbs)) fail(`构建入口不存在（检查 bin/main 路径）: ${entryAbs}`);

const exeName = `${appName.replace(/^@/, '').replace(/[/\\]/g, '-')}.exe`;
// 产物默认放到仓库的 .crane-app-build/<name>/server/，不放扩展目录内，
// 避免污染扩展分发目录（市场清单校验会把扩展目录里的多余文件判为未登记）。
const defaultOut = path.join(ROOT, '.crane-app-build', exeName.replace(/\.exe$/, ''), 'server', exeName);
const outFile = outFlagIdx >= 0 ? path.resolve(process.argv[outFlagIdx + 1]) : defaultOut;
fs.mkdirSync(path.dirname(outFile), { recursive: true });

const bunArgs = ['build', entryAbs, '--compile', '--outfile', outFile];
if (target) bunArgs.push('--target', target);

log(`应用: ${appName}`);
log(`入口: ${entryRel}`);
log(`内嵌资源: ${assets.size} 个`);
log(`改写文件: ${patchedFiles} 个`);
log(`运行: ${BUN_BIN} ${bunArgs.join(' ')}`);

try {
  execFileSync(BUN_BIN, bunArgs, { stdio: 'inherit', cwd: appDir });
} catch (err) {
  fail(`bun build 失败: ${err.message}`);
} finally {
  // 清理中间目录，避免污染扩展源码目录（市场清单校验会扫描）。
  try {
    fs.rmSync(buildDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

const sizeMb = (fs.statSync(outFile).size / (1024 * 1024)).toFixed(1);
log(`✅ 已生成单文件 exe: ${outFile} (${sizeMb} MB)`);
log(`Crane 里作为外部 MCP 服务器加载时，command 指向该 exe 即可。`);
