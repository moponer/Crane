import type { ExtensionConfig } from '../types/extensions';
import { getAcpClient } from './acpConnection';
import { extensionConfigToGooseExtension, gooseExtensionToExtensionConfig } from './extensions';
import { isRetiredExtensionName } from '../utils/retiredExtensions';

export type SessionExtension = ExtensionConfig & { extensionKey: string };

export async function getSessionExtensions(sessionId: string): Promise<SessionExtension[]> {
  const client = await getAcpClient();
  const response = await client.goose.sessionExtensionsList_unstable({ sessionId });
  const extensionKeys = new Set<string>();
  const extensions: SessionExtension[] = [];

  for (const entry of response.extensions) {
    if (extensionKeys.has(entry.extensionKey)) {
      throw new Error(`Duplicate session extension key '${entry.extensionKey}'`);
    }
    extensionKeys.add(entry.extensionKey);

    const config = gooseExtensionToExtensionConfig(entry.extension);
    if (config) {
      extensions.push({ ...config, extensionKey: entry.extensionKey });
    }
  }

  return extensions;
}

export async function addSessionExtension(
  sessionId: string,
  config: ExtensionConfig
): Promise<void> {
  const extension = extensionConfigToGooseExtension(config);
  if (!extension) {
    throw new Error(`Unsupported extension type for ACP: ${config.type}`);
  }
  const client = await getAcpClient();
  await client.goose.sessionExtensionsAdd_unstable({ sessionId, extension });
}

export async function removeSessionExtension(
  sessionId: string,
  extensionKey: string
): Promise<void> {
  const client = await getAcpClient();
  await client.goose.sessionExtensionsRemove_unstable({ sessionId, extensionKey });
}

/**
 * 兼容迁移：老版本会话快照里可能保留已下线的扩展条目（hx-modules 模块桥、
 * hx-model 实验模块），它们指向已经不存在的实现。这里统一清掉这类残留，
 * 避免恢复历史会话时报错或在扩展菜单里重新出现。
 */
export async function retireStaleModulesExtension(sessionId: string): Promise<void> {
  try {
    const extensions = await getSessionExtensions(sessionId);
    const stale = extensions.filter(
      (ext) => isRetiredExtensionName(ext.name) || isRetiredExtensionName(ext.extensionKey)
    );
    for (const ext of stale) {
      await removeSessionExtension(sessionId, ext.extensionKey);
    }
    if (stale.length > 0) {
      console.info(
        `[session-extensions] removed ${stale.length} retired extension entr${
          stale.length === 1 ? 'y' : 'ies'
        } from session ${sessionId}`
      );
    }
  } catch (error) {
    console.warn('[session-extensions] failed to retire stale extensions', error);
  }
}
