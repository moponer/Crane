import type { ExtensionConfig } from '../types/extensions';
import { MODULES_ENABLED } from '../featureFlags';
import { getAcpClient } from './acpConnection';
import { extensionConfigToGooseExtension, gooseExtensionToExtensionConfig } from './extensions';

export const MODULES_EXTENSION_NAME = 'hx-modules';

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
 * 模块系统已关闭时，历史会话快照里仍可能保留 hx-modules 桥条目，
 * 指向已不存在的 hx-mcp-bridge.exe，导致每次恢复会话都报 os error 3。
 * 这里把这类条目从会话里清掉；下次加载就不会再尝试拉起。
 */
export async function retireStaleModulesExtension(sessionId: string): Promise<void> {
  if (MODULES_ENABLED) return;
  try {
    const extensions = await getSessionExtensions(sessionId);
    const stale = extensions.filter(
      (ext) =>
        ext.extensionKey === MODULES_EXTENSION_NAME ||
        ext.name.trim().toLowerCase().replace(/\s+/g, '-') === MODULES_EXTENSION_NAME
    );
    for (const ext of stale) {
      await removeSessionExtension(sessionId, ext.extensionKey);
    }
    if (stale.length > 0) {
      console.info(
        `[session-extensions] removed ${stale.length} stale ${MODULES_EXTENSION_NAME} entr${
          stale.length === 1 ? 'y' : 'ies'
        } from session ${sessionId}`
      );
    }
  } catch (error) {
    console.warn('[session-extensions] failed to retire stale modules bridge', error);
  }
}
