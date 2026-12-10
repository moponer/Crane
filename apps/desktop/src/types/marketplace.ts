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
  /** 该扩展是否自带 MCP Apps 界面（ui:// 资源）。客户端据此在市场卡片上打角标。 */
  has_ui?: boolean;
}

export interface MarketplaceIndex {
  marketplace: string;
  version: number;
  updated_at: string;
  description?: string;
  extensions: MarketplaceIndexEntry[];
}

export interface MarketplaceInstallFile {
  /** 相对安装目录的路径，统一用 / 分隔。 */
  path: string;
  /** 文件正文地址，必须指向白名单内的 https 主机。 */
  url: string;
}

export interface MarketplaceInstallSpec {
  type: 'stdio' | 'streamable_http';
  cmd?: string;
  /** `${EXTENSION_DIR}` 是扩展在本机的绝对目录占位符，安装时由客户端自动替换。 */
  args_template?: string[];
  timeout?: number;
  note?: string;
  /** 一键安装：需要下载的源文件清单。有它就不必再让用户手工 clone。 */
  files?: MarketplaceInstallFile[];
  /** 落盘后是否在扩展目录执行 npm install（装 @modelcontextprotocol/sdk 等依赖）。 */
  install_deps?: boolean;
  /** 依赖安装超时（秒），默认 180。 */
  install_deps_timeout?: number;
  /** 手工安装步骤，仅在没有 files 时作为兜底说明展示。 */
  steps?: string[];
}

/** 扩展自带的一个 MCP Apps 界面（ui:// 资源）。 */
export interface MarketplaceUiResource {
  /** 与扩展 resources/list 里声明的一致，必须以 ui:// 开头。 */
  uri: string;
  /** 面板标题，用于市场角标和「应用」页展示。 */
  title?: string;
  /** 面板 HTML 在扩展目录内的相对路径，必须同时出现在 install.files 里。 */
  path: string;
  /** 独立窗口初始宽高（像素），缺省由客户端取 800×600。 */
  width?: number;
  height?: number;
}

/** 扩展的界面声明。目前只声明资源清单，客户端据此提示「装完去哪打开」。 */
export interface MarketplaceUiSpec {
  resources: MarketplaceUiResource[];
}

/** 渲染进程发起一键安装时的请求体。 */
export interface MarketplaceInstallRequest {
  id: string;
  version: string;
  files: MarketplaceInstallFile[];
  installDeps?: boolean;
  installDepsTimeoutMs?: number;
}

export interface MarketplaceInstallResult {
  /** 实际落地目录，替换 args_template 里的 `${EXTENSION_DIR}`。 */
  dir: string;
  fileCount: number;
  depsInstalled: boolean;
}

export interface MarketplaceExtension extends MarketplaceIndexEntry {
  license?: string;
  repository?: string;
  readme?: string;
  install: MarketplaceInstallSpec;
  /** 扩展自带的 MCP Apps 面板；有它就能在「应用」页打开独立设置窗口。 */
  ui?: MarketplaceUiSpec;
  permissions?: {
    recommendation?: 'confirm' | 'always_allow';
    note?: string;
  };
  platforms?: string[];
  requirements?: Record<string, string>;
}
