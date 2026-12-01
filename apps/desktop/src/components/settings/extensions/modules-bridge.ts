// Crane 模块桥注册：确保引擎配置里恰好有一个指向 hx-mcp-bridge 的 stdio 扩展。
// 与 bundled-extensions 同一模式（首启/每次启动对齐），但 cmd 是运行时路径，
// 不能走静态 JSON，因此单独成文件。

import type { ExtensionConfig } from '../../../types/extensions';
import type { FixedExtensionEntry } from '../../ConfigContext';
import { nameToKey } from './utils';

export const MODULES_EXTENSION_NAME = 'hx-modules';

/**
 * 模块能力关闭时清理历史注册：早期版本把 hx-mcp-bridge 注册成了引擎扩展，
 * 只关掉「注册逻辑」而不删条目，引擎仍会继续拉起这个进程。
 */
export async function retireModulesBridge(
  existingExtensions: FixedExtensionEntry[],
  removeExtensionFn: (configKey: string) => Promise<void>
): Promise<void> {
  const key = nameToKey(MODULES_EXTENSION_NAME);
  if (!existingExtensions.some((ext) => nameToKey(ext.name) === key)) {
    return;
  }
  try {
    await removeExtensionFn(key);
  } catch (error) {
    console.error('[modules-bridge] 清理 hx-modules 扩展失败:', error);
  }
}

export async function ensureModulesBridge(
  existingExtensions: FixedExtensionEntry[],
  addExtensionFn: (name: string, config: ExtensionConfig, enabled: boolean) => Promise<void>,
  removeExtensionFn: (configKey: string) => Promise<void>
): Promise<void> {
  const dbg = (message: string) => {
    try {
      void window.electron.modules.debugLog(message);
    } catch {
      /* 调试通道不可用时忽略 */
    }
  };
  try {
    const info = (await window.electron.modules.list()) as {
      bridgePath: string;
      bridgeAvailable?: boolean;
      modulesDir: string;
    };
    dbg(`list ok: bridge=${info.bridgePath} available=${info.bridgeAvailable} dir=${info.modulesDir}`);
    // 二进制缺失（如打包缺资源）时不要注册扩展，并把历史条目清掉；
    // 模块页会展示构建/打包指引。
    if (!info.bridgePath || info.bridgeAvailable === false) {
      dbg('hx-mcp-bridge 缺失，跳过注册并清理旧条目');
      await retireModulesBridge(existingExtensions, removeExtensionFn);
      return;
    }

    const key = nameToKey(MODULES_EXTENSION_NAME);
    const existing = existingExtensions.find((ext) => nameToKey(ext.name) === key);
    const existingArgs =
      existing && 'args' in existing ? (existing as { args?: string[] }).args : undefined;
    const argsAligned =
      Array.isArray(existingArgs) &&
      existingArgs[0] === '--modules' &&
      existingArgs[1] === info.modulesDir;
    const alreadyAligned =
      existing &&
      'bundled' in existing &&
      existing.bundled === true &&
      'cmd' in existing &&
      (existing as { cmd?: string }).cmd === info.bridgePath &&
      argsAligned;

    if (alreadyAligned) {
      dbg('桥扩展已对齐，跳过');
      return;
    }
    // 已存在但路径/模块目录不对（重装、换 target、改名迁移）→ 先删旧的再注册新的
    if (existing) {
      dbg(
        `桥扩展参数变更，删除旧条目: cmd=${(existing as { cmd?: string }).cmd} args=${(existingArgs || []).join(' ')}`
      );
      try {
        await removeExtensionFn(key);
      } catch (e) {
        dbg(`删除旧条目失败（继续尝试注册）: ${e}`);
      }
    }

    const config: ExtensionConfig = {
      type: 'stdio',
      name: MODULES_EXTENSION_NAME,
      description: 'Crane 模块桥：把所有已启用模块的工具聚合成一个 MCP 端点',
      timeout: 300,
      cmd: info.bridgePath,
      args: ['--modules', info.modulesDir],
      env_keys: [],
      bundled: true,
    };
    await addExtensionFn(MODULES_EXTENSION_NAME, config, true);
    dbg('桥扩展注册完成');
  } catch (error) {
    dbg(`ensureModulesBridge 失败: ${error}`);
    throw error;
  }
}
