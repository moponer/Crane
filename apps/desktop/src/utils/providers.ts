import type { ProviderDetails } from '../types/providers';

/**
 * 引擎把「所有必填字段都有默认值」也算作 configured，所以内置 CLI/本地
 * 供应商即使没保存过任何配置也会显示“已配置”。这里再叠一层：
 * 有配置字段的供应商，必须真的保存过字段（has_stored_config），
 * 才在 UI 上算已配置；没有配置字段的供应商维持引擎判断。
 */
export function isProviderConfigured(provider: ProviderDetails): boolean {
  if (!provider.is_configured) return false;
  if (provider.metadata.config_keys.length === 0) return true;
  return provider.has_stored_config !== false;
}
