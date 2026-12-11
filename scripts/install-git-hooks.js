#!/usr/bin/env node
/**
 * 安装仓库自带的 git 钩子。
 *
 * 本仓库没有根 package.json，也没有 husky/lint-staged，所以直接用
 * `git config core.hooksPath scripts/githooks` 指向仓库内的钩子目录。
 * 脚本幂等：重复执行只会重设同一个值。
 *
 *   node scripts/install-git-hooks.js            # 安装
 *   node scripts/install-git-hooks.js --check    # 只检查是否已安装（已安装 exit 0）
 *   node scripts/install-git-hooks.js --uninstall
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const HOOKS_DIR = 'scripts/githooks';
const HOOK_FILES = ['pre-commit'];

function git(args, options = {}) {
  return execFileSync('git', args, { encoding: 'utf8', ...options }).trim();
}

function repoRoot() {
  return git(['rev-parse', '--show-toplevel']);
}

function currentHooksPath(root) {
  try {
    return git(['config', '--get', 'core.hooksPath'], { cwd: root });
  } catch {
    return '';
  }
}

function main(argv) {
  const root = repoRoot();
  const checkOnly = argv.has('--check');
  const uninstall = argv.has('--uninstall');

  const hooksDirAbs = path.join(root, HOOKS_DIR);
  if (!fs.existsSync(hooksDirAbs)) {
    console.error(`找不到钩子目录：${hooksDirAbs}`);
    process.exitCode = 1;
    return;
  }

  const installed = currentHooksPath(root);

  if (checkOnly) {
    if (installed === HOOKS_DIR) {
      console.log(`git 钩子已安装：core.hooksPath=${installed}`);
    } else {
      console.log(
        `git 钩子未安装（当前 core.hooksPath=${installed || '未设置'}）；` +
          '执行 node scripts/install-git-hooks.js'
      );
      process.exitCode = 1;
    }
    return;
  }

  if (uninstall) {
    if (!installed) {
      console.log('core.hooksPath 未设置，无需卸载');
      return;
    }
    git(['config', '--unset', 'core.hooksPath'], { cwd: root });
    console.log('已移除 core.hooksPath，git 钩子不再生效');
    return;
  }

  for (const name of HOOK_FILES) {
    const file = path.join(hooksDirAbs, name);
    if (!fs.existsSync(file)) {
      console.warn(`警告：${HOOKS_DIR}/${name} 不存在，跳过`);
      continue;
    }
    try {
      fs.chmodSync(file, 0o755);
    } catch {
      // Windows 上 chmod 是空操作；git 依靠 shebang 执行，忽略即可。
    }
  }

  git(['config', 'core.hooksPath', HOOKS_DIR], { cwd: root });
  console.log(`已安装 git 钩子：core.hooksPath=${HOOKS_DIR}`);
  console.log('提交时会自动运行 scripts/check-privacy-leaks.js（仅扫描暂存区）');
  console.log('全量审计：node scripts/check-privacy-leaks.js --all');
}

main(new Set(process.argv.slice(2)));
