#!/usr/bin/env node
/**
 * Build the Crane engine from `engine/goose` and copy the binary to the two
 * places the app expects:
 *   - apps/desktop/src/bin/crane-engine(.exe)  (dev + electron-forge extraResource)
 *   - vendor/goose/<version>/goose-package/    (recorded artifact)
 *
 * Usage:
 *   node scripts/build-engine.js                 build, copy, verify hash
 *   node scripts/build-engine.js --if-missing    reuse src/bin binary if present
 *   node scripts/build-engine.js --check         verify existing binary against goose.lock.json
 *   node scripts/build-engine.js --update-lock   write the new size/sha256 into goose.lock.json
 *
 * Env:
 *   SKIP_ENGINE_BUILD=1   reuse apps/desktop/src/bin binary (must exist)
 *   CARGO_TARGET_DIR=...  override cargo target directory (useful for caches)
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const lockPath = path.join(root, 'goose.lock.json');
const engineDir = path.join(root, 'engine', 'goose');
const isWindows = process.platform === 'win32';
const binaryName = isWindows ? 'crane-engine.exe' : 'crane-engine';
const builtBinaryName = isWindows ? 'goose.exe' : 'goose';

const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check');
const updateLock = args.has('--update-lock');
const ifMissing = args.has('--if-missing');
const skipBuildEnv = ['1', 'true'].includes((process.env.SKIP_ENGINE_BUILD || '').toLowerCase());

function fail(message) {
  console.error(`[engine] ${message}`);
  process.exit(1);
}

function sha256(filePath) {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  return new Promise((resolve, reject) => {
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function copyBinary(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
  return {
    filePath: destination,
    size: fs.statSync(destination).size,
    sha256: await sha256(destination),
  };
}

async function main() {
if (!fs.existsSync(lockPath)) fail(`missing ${lockPath}`);
const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
const version = lock.version;
if (!version) fail('goose.lock.json is missing version');
if (!lock.engine || typeof lock.engine.build_command !== 'string') {
  fail('goose.lock.json is missing engine.build_command');
}
const featuresMatch = lock.engine.build_command.match(/--features\s+"([^"]+)"/);
if (!featuresMatch) {
  fail('engine.build_command must contain --features "<list>"');
}
const features = featuresMatch[1];

const srcDest = path.join(root, 'apps', 'desktop', 'src', 'bin', binaryName);
const vendorDest = path.join(root, 'vendor', 'goose', version, 'goose-package', binaryName);

if (checkOnly) {
  const target = fs.existsSync(vendorDest) ? vendorDest : fs.existsSync(srcDest) ? srcDest : null;
  if (!target) fail('no built engine binary found; run node scripts/build-engine.js first');
  const actual = await sha256(target);
  const expected = lock.engine.sha256;
  console.log(`[engine] ${path.relative(root, target)}`);
  console.log(`[engine] sha256 ${actual}`);
  if (expected && actual !== expected) {
    fail(`sha256 does not match goose.lock.json (expected ${expected})`);
  }
  console.log('[engine] hash matches goose.lock.json');
  process.exit(0);
}

if (!fs.existsSync(path.join(engineDir, 'Cargo.toml'))) {
  fail(`engine source is missing: ${engineDir}`);
}

const targetDir = process.env.CARGO_TARGET_DIR
  ? path.resolve(engineDir, process.env.CARGO_TARGET_DIR)
  : path.join(engineDir, 'target');
const builtBinary = path.join(targetDir, 'release', builtBinaryName);
const canReuse = ifMissing || skipBuildEnv;
let sourceBinary;
if (canReuse && fs.existsSync(srcDest)) {
  sourceBinary = srcDest;
  console.log(`[engine] reusing ${path.relative(root, srcDest)}`);
} else {
  const cargoCheck = spawnSync('cargo', ['--version'], { stdio: 'ignore' });
  if (cargoCheck.error || cargoCheck.status !== 0) {
    fail(
      'cargo was not found. Install Rust (https://rustup.rs) and re-run; ' +
        'engine/goose/rust-toolchain.toml pins the required toolchain.'
    );
  }

  console.log(`[engine] building goose ${version} from engine/goose ...`);
  console.log('[engine] this can take a while on the first run');
  const localConfig = path.join(root, 'engine.local.toml');
  const configArgs = fs.existsSync(localConfig) ? ['--config', localConfig] : [];
  const build = spawnSync(
    'cargo',
    [
      'build',
      '--release',
      '-p',
      'goose-cli',
      '--bin',
      'goose',
      '--no-default-features',
      '--features',
      features,
      ...configArgs,
    ],
    { cwd: engineDir, stdio: 'inherit', env: process.env }
  );
  if (build.error) fail(`failed to start cargo: ${build.error.message}`);
  if (build.status !== 0) fail(`cargo build failed with exit code ${build.status}`);
  sourceBinary = builtBinary;
}

if (!fs.existsSync(sourceBinary)) {
  fail(`engine binary was not produced: ${path.relative(root, sourceBinary)}`);
}

const srcInfo =
  path.resolve(sourceBinary) === path.resolve(srcDest)
    ? { filePath: srcDest, size: fs.statSync(srcDest).size, sha256: await sha256(srcDest) }
    : await copyBinary(sourceBinary, srcDest);
const vendorInfo =
  path.resolve(sourceBinary) === path.resolve(vendorDest)
    ? { filePath: vendorDest, size: fs.statSync(vendorDest).size, sha256: await sha256(vendorDest) }
    : await copyBinary(sourceBinary, vendorDest);
console.log(`[engine] source ${path.relative(root, srcInfo.filePath)}`);
console.log(`[engine] copied ${path.relative(root, srcDest)}`);
console.log(`[engine] copied ${path.relative(root, vendorDest)}`);
console.log(`[engine] size ${vendorInfo.size} bytes`);
console.log(`[engine] sha256 ${vendorInfo.sha256}`);

if (lock.engine.sha256 && vendorInfo.sha256 !== lock.engine.sha256) {
  console.warn('[engine] binary hash differs from goose.lock.json');
  if (updateLock) {
    lock.engine.size_bytes = vendorInfo.size;
    lock.engine.sha256 = vendorInfo.sha256;
    fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    console.log('[engine] updated goose.lock.json');
  } else {
    console.warn('[engine] after verifying the build, run with --update-lock');
  }
}
}

main().catch((error) => fail(error && error.message ? error.message : String(error)));
