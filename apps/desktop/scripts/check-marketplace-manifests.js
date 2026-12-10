#!/usr/bin/env node
/**
 * 扩展市场清单校验脚本（离线，只读文件系统）。
 *
 * 防止三类漂移：
 *   1. marketplace/extensions/<id>.json 的 files 清单与 extensions/<id>/ 实际文件不一致
 *   2. files[].url 与 path 不对应（改了 path 忘改 url，或写死了别的分支/仓库）
 *   3. marketplace/index.json 的目录条目与详情条目版本/标题/标签不一致，或漏登记
 *
 * 用法：
 *   node scripts/check-marketplace-manifests.js          # 校验，有问题退出码 1
 *   node scripts/check-marketplace-manifests.js --fix    # 修正 url 并补齐缺失的 files 条目
 */
const fs = require('fs');
const path = require('path');

const projectDir = path.join(__dirname, '..');
const repoDir = path.join(projectDir, '..', '..');
const marketplaceDir = path.join(repoDir, 'marketplace');
const extensionsDir = path.join(repoDir, 'extensions');
const indexPath = path.join(marketplaceDir, 'index.json');
const entriesDir = path.join(marketplaceDir, 'extensions');

const RAW_BASE = 'https://raw.githubusercontent.com/moponer/Crane/main';
const REPO_BASE = 'https://github.com/moponer/Crane/tree/main';
const EXTENSION_DIR_PLACEHOLDER = '${EXTENSION_DIR}';

/** 不随市场分发的文件：依赖、本地锁文件、测试与编辑器杂项 */
const NOT_SHIPPED_DIRS = new Set(['node_modules', 'test', 'tests', '__tests__', '.git']);
const NOT_SHIPPED_FILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', '.DS_Store', '.gitignore']);

const fixMode = process.argv.includes('--fix');
const problems = [];
const fixes = [];

function fail(message) {
  problems.push(message);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`${path.relative(repoDir, file)}: 无法解析 JSON（${error.message}）`);
    return null;
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/** 递归列出扩展源码目录里应当随市场分发的文件（posix 相对路径） */
function listShippableFiles(dir, prefix = '') {
  if (!fs.existsSync(dir)) return [];
  const output = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      if (NOT_SHIPPED_DIRS.has(item.name)) continue;
      output.push(...listShippableFiles(path.join(dir, item.name), relative));
      continue;
    }
    if (NOT_SHIPPED_FILES.has(item.name)) continue;
    output.push(relative);
  }
  return output.sort();
}

function isSafeRelativePath(value) {
  if (!isNonEmptyString(value)) return false;
  if (path.isAbsolute(value) || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\')) return false;
  const segments = value.split(/[\\/]+/);
  return segments.every((segment) => segment && segment !== '.' && segment !== '..');
}

function checkIndex(index) {
  if (!index) return new Map();
  if (index.marketplace !== 'crane') fail('marketplace/index.json: marketplace 必须是 "crane"');
  if (!Number.isInteger(index.version) || index.version < 1) {
    fail('marketplace/index.json: version 必须是 >= 1 的整数');
  }
  if (!isNonEmptyString(index.updated_at) || !/^\d{4}-\d{2}-\d{2}$/.test(index.updated_at)) {
    fail('marketplace/index.json: updated_at 必须是 YYYY-MM-DD');
  }
  if (!Array.isArray(index.extensions)) {
    fail('marketplace/index.json: extensions 必须是数组');
    return new Map();
  }

  const byId = new Map();
  for (const [position, entry] of index.extensions.entries()) {
    const where = `marketplace/index.json extensions[${position}]`;
    if (!entry || typeof entry !== 'object') {
      fail(`${where}: 必须是对象`);
      continue;
    }
    for (const field of ['id', 'name', 'version', 'title', 'description', 'author', 'type', 'entry']) {
      if (!isNonEmptyString(entry[field])) fail(`${where}: 缺少字段 ${field}`);
    }
    if (!Array.isArray(entry.tags) || entry.tags.length === 0) fail(`${where}: tags 不能为空`);
    if (entry.has_ui !== undefined && typeof entry.has_ui !== 'boolean') {
      fail(`${where}: has_ui 必须是布尔值`);
    }
    if (!['stdio', 'streamable_http'].includes(entry.type)) {
      fail(`${where}: type 必须是 stdio 或 streamable_http`);
    }
    if (byId.has(entry.id)) fail(`${where}: id 重复（${entry.id}）`);
    byId.set(entry.id, entry);

    const entryPath = typeof entry.entry === 'string' ? path.join(marketplaceDir, entry.entry) : null;
    if (!entryPath) continue;
    const resolved = path.resolve(entryPath);
    if (!resolved.startsWith(path.resolve(marketplaceDir) + path.sep)) {
      fail(`${where}: entry 必须落在 marketplace/ 目录内`);
      continue;
    }
    if (!fs.existsSync(resolved)) fail(`${where}: entry 指向的文件不存在（${entry.entry}）`);
  }
  return byId;
}

/**
 * 校验 ui 声明：扩展自带 MCP Apps 面板时，必须写清 URI、标题与面板文件路径，
 * 且面板文件要同时登记进 install.files——否则装到本机后扩展读不到 HTML，
 * 「应用」页会出现一个点开就报错的空面板。
 */
function checkUi(manifest, relativeFile, declaredPaths) {
  const ui = manifest.ui;
  if (ui === undefined) return;
  const where = `${relativeFile} ui`;
  if (!ui || typeof ui !== 'object' || Array.isArray(ui)) {
    fail(`${where}: ui 必须是对象`);
    return;
  }
  if (!Array.isArray(ui.resources) || ui.resources.length === 0) {
    fail(`${where}.resources: 必须是非空数组（不想声明界面的条目请整个删掉 ui 字段）`);
    return;
  }

  const seenUris = new Set();
  for (const [position, resource] of ui.resources.entries()) {
    const at = `${where}.resources[${position}]`;
    if (!resource || typeof resource !== 'object' || Array.isArray(resource)) {
      fail(`${at}: 必须是对象`);
      continue;
    }
    if (!isNonEmptyString(resource.uri) || !resource.uri.startsWith('ui://')) {
      fail(`${at}.uri: 必须以 ui:// 开头，且与扩展 resources/list 里声明的 URI 完全一致`);
    } else if (seenUris.has(resource.uri)) {
      fail(`${at}.uri: 重复（${resource.uri}）`);
    } else {
      seenUris.add(resource.uri);
    }
    if (!isNonEmptyString(resource.title)) {
      fail(`${at}: 缺少 title（市场角标与「应用」页都靠它显示）`);
    }
    if (!isSafeRelativePath(resource.path)) {
      fail(`${at}.path: 必须是扩展目录内的安全相对路径`);
    } else if (!declaredPaths.has(resource.path)) {
      fail(`${at}.path: ${resource.path} 未登记进 install.files（否则安装后读不到面板 HTML）`);
    }
    for (const dimension of ['width', 'height']) {
      const value = resource[dimension];
      if (value === undefined) continue;
      if (!Number.isInteger(value) || value < 200 || value > 4000) {
        fail(`${at}.${dimension}: 必须是 200~4000 的整数`);
      }
    }
  }
}

function checkManifest(file, manifest, indexEntry) {
  const relativeFile = path.relative(repoDir, file);
  const fixCountBefore = fixes.length;
  if (!manifest) return 0;
  if (!indexEntry) fail(`${relativeFile}: 未在 marketplace/index.json 的 extensions[] 里登记`);

  for (const field of ['id', 'name', 'version', 'title', 'description', 'author', 'license', 'readme']) {
    if (!isNonEmptyString(manifest[field])) fail(`${relativeFile}: 缺少字段 ${field}`);
  }
  if (!Array.isArray(manifest.tags) || manifest.tags.length === 0) fail(`${relativeFile}: tags 不能为空`);
  if (!isNonEmptyString(manifest.repository) || !manifest.repository.startsWith(REPO_BASE)) {
    fail(`${relativeFile}: repository 应为 ${REPO_BASE}/extensions/<id> 形式`);
  }

  const id = manifest.id;
  if (!isNonEmptyString(id)) return;
  if (path.basename(file, '.json') !== id) {
    fail(`${relativeFile}: 文件名必须与 id 一致（${id}.json）`);
  }

  const expectedReadmeUrl = `${RAW_BASE}/extensions/${id}/README.md`;
  if (manifest.readme !== expectedReadmeUrl) fail(`${relativeFile}: readme 应为 ${expectedReadmeUrl}`);

  if (indexEntry) {
    // 索引里的 type 对应详情里的 install.type（详情没有顶层 type 字段）
    for (const field of ['id', 'name', 'version', 'title', 'description', 'author']) {
      if (indexEntry[field] !== manifest[field]) {
        fail(`${relativeFile}: 字段 ${field} 与 index.json 不一致（index: ${JSON.stringify(indexEntry[field])}，详情: ${JSON.stringify(manifest[field])}）`);
      }
    }
    const indexTags = Array.isArray(indexEntry.tags) ? [...indexEntry.tags] : [];
    const manifestTags = Array.isArray(manifest.tags) ? [...manifest.tags] : [];
    if (JSON.stringify(indexTags) !== JSON.stringify(manifestTags)) {
      fail(`${relativeFile}: tags 与 index.json 不一致`);
    }
  }

  const install = manifest.install;
  if (!install || typeof install !== 'object') {
    fail(`${relativeFile}: 缺少 install`);
    return;
  }
  if (!['stdio', 'streamable_http'].includes(install.type)) {
    fail(`${relativeFile}: install.type 必须是 stdio 或 streamable_http`);
  }
  if (indexEntry && indexEntry.type !== install.type) {
    fail(`${relativeFile}: install.type 与 index.json 的 type 不一致`);
  }
  if (install.type === 'stdio') {
    if (!isNonEmptyString(install.cmd)) fail(`${relativeFile}: install.cmd 不能为空`);
    if (!Array.isArray(install.args_template) || install.args_template.some((arg) => typeof arg !== 'string')) {
      fail(`${relativeFile}: install.args_template 必须是字符串数组`);
    } else if (!install.args_template.some((arg) => arg.includes(EXTENSION_DIR_PLACEHOLDER))) {
      fail(`${relativeFile}: install.args_template 必须包含 ${EXTENSION_DIR_PLACEHOLDER} 占位符`);
    }
  }
  if (install.files !== undefined && !Array.isArray(install.files)) {
    fail(`${relativeFile}: install.files 必须是数组`);
    return;
  }

  const sourceDir = path.join(extensionsDir, id);
  const actualFiles = listShippableFiles(sourceDir);
  if (actualFiles.length === 0) {
    fail(`${relativeFile}: 源码目录 extensions/${id}/ 不存在或为空`);
  }

  const declared = Array.isArray(install.files) ? install.files : [];
  const seen = new Set();
  for (const [position, entry] of declared.entries()) {
    const where = `${relativeFile} install.files[${position}]`;
    if (!entry || typeof entry !== 'object') {
      fail(`${where}: 必须是对象`);
      continue;
    }
    if (!isSafeRelativePath(entry.path)) {
      fail(`${where}: path 必须是相对于扩展目录的安全相对路径（${JSON.stringify(entry.path)}）`);
      continue;
    }
    if (seen.has(entry.path)) fail(`${where}: path 重复（${entry.path}）`);
    seen.add(entry.path);

    const expectedUrl = `${RAW_BASE}/extensions/${id}/${entry.path}`;
    if (entry.url !== expectedUrl) {
      if (fixMode) {
        fixes.push(`${relativeFile}: 修正 url ${entry.url} → ${expectedUrl}`);
        entry.url = expectedUrl;
      } else {
        fail(`${where}: url 应为 ${expectedUrl}`);
      }
    }
    if (!fs.existsSync(path.join(sourceDir, entry.path))) {
      fail(`${where}: 仓库里没有对应文件 extensions/${id}/${entry.path}`);
    }
  }

  const missing = actualFiles.filter((file) => !seen.has(file));
  if (missing.length > 0) {
    if (fixMode) {
      for (const missingPath of missing) {
        declared.push({ path: missingPath, url: `${RAW_BASE}/extensions/${id}/${missingPath}` });
        fixes.push(`${relativeFile}: 补齐 files 条目 ${missingPath}`);
      }
    } else {
      fail(`${relativeFile}: 扩展目录里有未登记的待分发文件：${missing.join('、')}（加进 install.files 或移出分发目录）`);
    }
  }

  const manifestHasUi =
    Array.isArray(manifest.ui?.resources) && manifest.ui.resources.length > 0;
  if (indexEntry && Boolean(indexEntry.has_ui) !== manifestHasUi) {
    fail(
      `${relativeFile}: has_ui 与详情 ui 声明不一致（index: ${JSON.stringify(indexEntry.has_ui)}，详情: ${manifestHasUi}）`
    );
  }
  checkUi(manifest, relativeFile, seen);

  return fixes.length - fixCountBefore;
}

function main() {
  if (!fs.existsSync(indexPath)) {
    fail('marketplace/index.json 不存在');
  }

  const indexPath_ = indexPath;
  const index = fs.existsSync(indexPath_) ? readJson(indexPath_) : null;
  const indexEntries = checkIndex(index);

  const manifestFiles = fs.existsSync(entriesDir)
    ? fs
        .readdirSync(entriesDir)
        .filter((name) => name.endsWith('.json'))
        .sort()
    : [];
  if (manifestFiles.length === 0) fail('marketplace/extensions/ 下没有任何条目文件');

  const seenIds = new Set();
  for (const name of manifestFiles) {
    const file = path.join(entriesDir, name);
    const manifest = readJson(file);
    if (!manifest) continue;
    if (manifest.id) seenIds.add(manifest.id);
    const fixCount = checkManifest(file, manifest, indexEntries.get(manifest.id));
    // 只有真的产生修正才落盘，避免把无改动的文件重排成另一种格式
    if (fixMode && fixCount > 0) writeJson(file, manifest);
  }

  for (const [id] of indexEntries) {
    if (!seenIds.has(id)) fail(`marketplace/index.json: 条目 ${id} 没有对应的 marketplace/extensions/${id}.json`);
  }

  if (fixMode && fixes.length > 0) {
    for (const message of fixes) console.log(`fixed: ${message}`);
  }

  if (problems.length > 0) {
    console.error(`扩展市场清单校验失败（${problems.length} 项）：`);
    for (const message of problems) console.error(`  - ${message}`);
    if (!fixMode) console.error('提示：node scripts/check-marketplace-manifests.js --fix 可自动修正 url 与缺失的 files 条目。');
    process.exit(1);
  }

  console.log(`扩展市场清单校验通过：${seenIds.size} 个条目${fixes.length > 0 ? `，自动修正 ${fixes.length} 处` : ''}`);
}

main();
