/** 云端市场索引与条目类型。索引文件 marketplace/index.json 是唯一准入清单。 */

export interface MarketplaceIndexEntry {
  id: string;
  name: string;
  version: string;
  title: string;
  description: string;
  author?: string;
  tags?: string[];
  /** 安装通道类型，目前只消费 stdio。 */
  type: string;
  /** 详情条目文件相对索引所在目录的路径。 */
  entry: string;
}

export interface MarketplaceIndex {
  marketplace: string;
  version: number;
  updated_at: string;
  description?: string;
  extensions: MarketplaceIndexEntry[];
}

export interface MarketplaceInstallSpec {
  type: 'stdio' | 'streamable_http';
  cmd?: string;
  /** `${EXTENSION_DIR}` 是扩展在本机的绝对目录占位符，安装时由用户填写。 */
  args_template?: string[];
  timeout?: number;
  note?: string;
  steps?: string[];
}

export interface MarketplaceExtension extends MarketplaceIndexEntry {
  license?: string;
  repository?: string;
  readme?: string;
  install: MarketplaceInstallSpec;
  permissions?: {
    recommendation?: 'confirm' | 'always_allow';
    note?: string;
  };
  platforms?: string[];
  requirements?: Record<string, string>;
}
