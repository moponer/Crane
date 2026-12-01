#!/usr/bin/env node
/**
 * Build the Crane module system binaries and place them where the app looks
 * for them:
 *   - target/release/hx-mod(.exe)          → apps/desktop/src/bin/
 *   - target/release/hx-mcp-bridge(.exe)   → apps/desktop/src/bin/
 *
 * `src/bin` is electron-forge's extraResource directory, so packaged builds get
 * the same binaries; development reads them from target/release directly.
 *
 * Usage:
 *   node scripts/build-hx-modules.js               build + copy
 *   node scripts/build-hx-modules.js --if-missing  only build when src/bin is missing one
 *
 * Env:
 *   SKIP_HX_MODULE_BUILD=1   do not compile, only copy existing binaries
 *   CARGO_TARGET_DIR=...     override cargo target directory
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const isWindows = process.platform === 'win32';
const exe = isWindows ? '.exe' : '';
const binaries = ['hx-mod', 'hx-mcp-bridge'];
const destDir = path.join(root, 'apps', 'desktop', 'src', 'bin');
const targetDir = process.env.CARGO_TARGET_DIR
  ? path.resolve(root, process.env.CARGO_TARGET_DIR)
  : path.join(root, 'target');

const ifMissing = process.argv.includes('--if-missing');
const skipBuild = ['1', 'true'].includes((process.env.SKIP_HX_MODULE_BUILD || '').toLowerCase());

function source(name) {
  return path.join(targetDir, 'release', `${name}${exe}`);
}

function destination(name) {
  return path.join(destDir, `${name}${exe}`);
}

function allPresent() {
  return binaries.every((name) => fs.existsSync(destination(name)));
}

function build() {
  console.log('[hx-modules] building hx-mod and hx-mcp-bridge…');
  const result = spawnSync(
    'cargo',
    ['build', '--release', '-p', 'hx-module', '--bins'],
    { cwd: root, stdio: 'inherit' }
  );
  if (result.status !== 0) {
    console.error('[hx-modules] cargo build failed');
    process.exit(result.status ?? 1);
  }
}

function copy() {
  fs.mkdirSync(destDir, { recursive: true });
  for (const name of binaries) {
    const from = source(name);
    if (!fs.existsSync(from)) {
      console.error(`[hx-modules] missing build output: ${from}`);
      process.exit(1);
    }
    const to = destination(name);
    fs.copyFileSync(from, to);
    console.log(`[hx-modules] ${path.relative(root, to)}`);
  }
}

if (ifMissing && allPresent()) {
  console.log('[hx-modules] binaries already present, skipping build');
  process.exit(0);
} else if (skipBuild) {
  console.log('[hx-modules] SKIP_HX_MODULE_BUILD=1, reusing existing binaries');
} else {
  build();
}
copy();
