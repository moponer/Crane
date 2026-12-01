//! Crane 模块系统（hx-module）与壳的胶水层。
//!
//! 职责：
//! - 解析 hx-mcp-bridge / hx-mod 与模块目录路径（开发态 next/target/release，
//!   打包态 resources/bin；模块目录默认 %APPDATA%/Crane/modules）。
//! - `modules:list`：直接读模块目录（module.json + state.json + installed.json +
//!   crash.json），渲染层据此绘制模块页。
//! - 变更类操作（启停/安装/卸载）spawn `hx-mod` CLI，逻辑单一来源在 Rust 侧。
//! - 桥进程本身由 goose 引擎作为 stdio MCP server 拉起（见 ensureModulesBridge）。

import { app, ipcMain, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ModulesPathInfo {
  bridgePath: string;
  modCliPath: string;
  modulesDir: string;
}

/** hx 二进制的存放目录：开发态优先 target/release，其次 src/bin；打包态 resources/bin。 */
function hxToolDir(): string {
  if (!app.isPackaged) {
    // 开发态 cwd 是 apps/desktop（electron-forge start 的工作目录）。
    const releaseDir = path.join(process.cwd(), '..', '..', 'target', 'release');
    const binDir = path.join(process.cwd(), 'src', 'bin');
    const exe = process.platform === 'win32' ? '.exe' : '';
    return existsSync(path.join(releaseDir, `hx-mod${exe}`)) ? releaseDir : binDir;
  }
  return path.join(process.resourcesPath, 'bin');
}

export function hxModulesDir(): string {
  return process.env.HX_MODULES_DIR || path.join(app.getPath('userData'), 'modules');
}

export function hxPathInfo(): ModulesPathInfo {
  const dir = hxToolDir();
  const exe = process.platform === 'win32' ? '.exe' : '';
  return {
    bridgePath: path.join(dir, `hx-mcp-bridge${exe}`),
    modCliPath: path.join(dir, `hx-mod${exe}`),
    modulesDir: hxModulesDir(),
  };
}

/** 路径存在性单独暴露，渲染层据此显示“缺少二进制”，而不是盲目注册扩展。 */
export function hxPathAvailability() {
  const info = hxPathInfo();
  return {
    ...info,
    bridgeAvailable: existsSync(info.bridgePath),
    modCliAvailable: existsSync(info.modCliPath),
  };
}

async function readJsonSafe(file: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function runHxMod(args: string[]): Promise<{ ok: boolean; output: string }> {
  const { modCliPath, modulesDir } = hxPathInfo();
  try {
    const { stdout, stderr } = await execFileAsync(modCliPath, [modulesDir, ...args], {
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { ok: true, output: (stdout + stderr).trim() };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      output: (err.stdout || '') + (err.stderr || '') + (err.message || ''),
    };
  }
}

/** 列出模块：清单 + 启用状态 + 安装台账 + 崩溃标记，一次读完。 */
async function listModules(): Promise<Record<string, unknown>> {
  const info = hxPathAvailability();
  await fs.mkdir(info.modulesDir, { recursive: true });
  const state = await readJsonSafe(path.join(info.modulesDir, 'state.json'));
  const installed = await readJsonSafe(path.join(info.modulesDir, 'installed.json'));
  const crashed = await readJsonSafe(path.join(info.modulesDir, 'crash.json'));
  const enabledMap = (state['enabled'] ?? {}) as Record<string, boolean>;
  const ledger = (installed['modules'] ?? {}) as Record<string, Record<string, unknown>>;

  const modules: Array<Record<string, unknown>> = [];
  let entries: string[];
  try {
    entries = await fs.readdir(info.modulesDir);
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    const dir = path.join(info.modulesDir, entry);
    const manifest = await readJsonSafe(path.join(dir, 'module.json'));
    if (!manifest['id']) continue; // 非模块目录（state.json / crash.json 等被 id 缺席自然过滤）
    const id = String(manifest['id']);
    const contributes = (manifest['contributes'] ?? {}) as Record<string, unknown>;
    modules.push({
      id,
      name: manifest['name'] ?? id,
      version: manifest['version'] ?? '',
      kind: manifest['kind'] ?? '',
      description: manifest['description'] ?? '',
      tools: contributes['tools'] ?? [],
      views: contributes['views'] ?? [],
      commands: contributes['commands'] ?? [],
      capabilities: manifest['capabilities'] ?? {},
      autostart: manifest['autostart'] ?? false,
      lazy: manifest['lazy'] ?? false,
      enabled: enabledMap[id] ?? true,
      installed: Boolean(ledger[id]),
      crashed: Boolean(crashed[id]),
      crashReason: crashed[id] ?? null,
      dir,
    });
  }
  modules.sort((a, b) => String(a['id']).localeCompare(String(b['id'])));
  return { ...info, modules };
}

export function registerModulesIpc(): void {
  ipcMain.handle('modules:list', () => listModules());
  ipcMain.handle('modules:open-folder', async () => {
    const { modulesDir } = hxPathInfo();
    await fs.mkdir(modulesDir, { recursive: true });
    return shell.openPath(modulesDir);
  });
  // 渲染层诊断通道：把模块桥注册过程的关键事件打到主进程 stdout（进 GUI 日志）。
  ipcMain.handle('modules:debug-log', (_event, message: string) => {
    console.error('[modules-bridge]', message);
    return true;
  });
  ipcMain.handle('modules:set-enabled', (_event, id: string, on: boolean) =>
    runHxMod([on ? 'enable' : 'disable', id])
  );
  ipcMain.handle('modules:uninstall', (_event, id: string) => runHxMod(['uninstall', id]));
  ipcMain.handle(
    'modules:install',
    (
      _event,
      payload: {
        source: 'github' | 'url' | 'zip' | 'local';
        value: string;
        asset?: string;
        sha256?: string;
      }
    ) => {
      const { source, value, asset, sha256 } = payload ?? { source: '', value: '' };
      if (!value) return Promise.resolve({ ok: false, output: '缺少安装来源' });
      const defaultAsset =
        process.platform === 'darwin'
          ? '*macos*.zip'
          : process.platform === 'linux'
            ? '*linux*.zip'
            : '*windows*.zip';
      switch (source) {
        case 'github':
          return runHxMod([
            'install-github',
            value,
            asset?.trim() || defaultAsset,
            ...(sha256 ? [sha256] : []),
          ]);
        case 'url':
          return runHxMod(['install-url', value, ...(sha256 ? [sha256] : [])]);
        case 'zip':
          return runHxMod(['install-zip', value]);
        case 'local':
          return runHxMod(['install-local', value]);
        default:
          return Promise.resolve({ ok: false, output: `未知安装来源: ${source}` });
      }
    }
  );
}
