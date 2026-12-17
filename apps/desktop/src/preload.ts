import Electron, { contextBridge, ipcRenderer, webUtils } from 'electron';
import { Recipe } from './recipe';
import type { GooseApp } from './types/apps';
import type { Settings, SettingKey } from './utils/settings';
import type {
  FrostedBackgroundReadResult,
  FrostedBackgroundState,
  FrostedBuiltinBackground,
  PickFrostedBackgroundResult,
} from './types/frostedBackground';
import { defaultSettings } from './utils/settings';
import type {
  ScreenshotCompleteRequest,
  ScreenshotDisplayPayload,
} from './screenshot/types';
import type { OpenExternalUrlResult } from './utils/urlSecurity';
import type { MemoryEpisode } from './utils/memoryEpisodes';
import type { MemoryMetaFile } from './utils/memoryMeta';
import type {
  MarketplaceInstallRequest,
  MarketplaceInstallResult,
  MarketplaceIndex,
  MarketplaceRevokedVersion,
} from './types/marketplace';

// Mapping from settings keys to their old localStorage keys for lazy migration
const localStorageKeyMap: Partial<Record<SettingKey, string>> = {
  theme: 'theme',
  useSystemTheme: 'use_system_theme',
  responseStyle: 'response_style',
  seenAnnouncementIds: 'seenAnnouncementIds',
};

// Parse localStorage value based on the setting key
function parseLocalStorageValue<K extends SettingKey>(
  key: K,
  rawValue: string
): Settings[K] | null {
  try {
    switch (key) {
      case 'theme':
        return (rawValue === 'dark' || rawValue === 'light' || rawValue === 'frosted'
          ? rawValue
          : null) as Settings[K];
      case 'useSystemTheme':
        return (rawValue === 'true') as unknown as Settings[K];
      case 'responseStyle':
        return rawValue as Settings[K];
      case 'seenAnnouncementIds':
        return JSON.parse(rawValue) as Settings[K];
      default:
        return null;
    }
  } catch {
    return null;
  }
}

interface NotificationData {
  title: string;
  body: string;
}

interface MessageBoxOptions {
  type?: 'none' | 'info' | 'error' | 'question' | 'warning';
  buttons?: string[];
  defaultId?: number;
  title?: string;
  message: string;
  detail?: string;
}

interface MessageBoxResponse {
  response: number;
  checkboxChecked?: boolean;
}

interface SaveDialogOptions {
  title?: string;
  defaultPath?: string;
  buttonLabel?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
  message?: string;
  nameFieldLabel?: string;
  showsTagField?: boolean;
}

interface SaveDialogResponse {
  canceled: boolean;
  filePath?: string;
}

interface FileResponse {
  file: string;
  filePath: string;
  error: string | null;
  found: boolean;
}

const config = JSON.parse(process.argv.find((arg) => arg.startsWith('{')) || '{}');

interface UpdaterEvent {
  event: string;
  data?: unknown;
}

export interface CreateChatWindowOptions {
  query?: string;
  dir?: string;
  version?: string;
  resumeSessionId?: string;
  viewType?: string;
  recipeId?: string;
}

// Define the API types in a single place
type RemoteHostStatusView = {
  enabled: boolean;
  state:
    | 'disabled'
    | 'starting'
    | 'connecting'
    | 'online'
    | 'reconnecting'
    | 'auth-required'
    | 'revoked'
    | 'error';
  backend: 'crane';
  device?: { deviceId: string; name: string; account?: string };
  peers: Array<{ peer: string; transport: 'Relay' }>;
  lastErrorCode?: string;
  updatedAt: number;
};

type RemoteHostConfigureView = {
  enabled?: boolean;
  baseUrl?: string;
  deviceName?: string;
  workspaceRoots?: string[];
};

type RemoteHostLoginView = {
  baseUrl: string;
  email: string;
  password: string;
  deviceName: string;
  workspaceRoots: string[];
};

type RemoteHostAccountView = {
  signedIn: boolean;
  email?: string;
  models?: unknown;
  usage?: unknown;
  error?: string;
};

type AccountStatusView = {
  isLoggedIn: boolean;
  nickname?: string;
  email?: string;
  balance?: number | null;
  currency?: string;
};

/** 账号模型目录中用于展示徽章的元数据（免费标记与费率）。 */
type AccountModelCatalogView = {
  providerName: string;
  currency: string;
  allowPaid: boolean;
  freeQuota: { dailyTokens: number; usedTokens: number; remainingTokens: number } | null;
  wallet: { balanceMicros: number; availableMicros: number };
  items: {
    id: string;
    free: boolean;
    vendor?: string;
    contextWindow?: number;
    inputMicrosPerMillion: number;
    outputMicrosPerMillion: number;
  }[];
};

type ElectronAPI = {
  platform: string;
  arch: string;
  reactReady: () => void;
  getConfig: () => Record<string, unknown>;
  directoryChooser: () => Promise<Electron.OpenDialogReturnValue>;
  createChatWindow: (options?: CreateChatWindowOptions) => void;
  logInfo: (txt: string) => void;
  showNotification: (data: NotificationData) => void;
  showMessageBox: (options: MessageBoxOptions) => Promise<MessageBoxResponse>;
  showSaveDialog: (options: SaveDialogOptions) => Promise<SaveDialogResponse>;
  reloadApp: () => void;
  checkForOllama: () => Promise<boolean>;
  setCustomProviderVision: (
    providerId: string,
    vision: boolean | Record<string, boolean>
  ) => Promise<boolean>;
  selectFileOrDirectory: (defaultPath?: string) => Promise<string | null>;
  selectImportSessionFile: () => Promise<{
    filePath: string;
    contents: string;
    error?: string;
  } | null>;
  selectRecipeFile: () => Promise<FileResponse | null>;
  readGoosehints: () => Promise<FileResponse>;
  writeGoosehints: (content: string) => Promise<boolean>;
  globalHints: {
    read: (file: 'hints' | 'agents') => Promise<FileResponse>;
    write: (file: 'hints' | 'agents', content: string) => Promise<boolean>;
  };
  memory: {
    registerSessionDirectory: (directory: string) => Promise<boolean>;
    list: (scope: 'global' | 'local') => Promise<
      Array<{
        name: string;
        scope: 'global' | 'local';
        entryCount: number;
        filePath: string;
      }>
    >;
    read: (category: string, scope: 'global' | 'local') => Promise<string | null>;
    write: (category: string, scope: 'global' | 'local', content: string) => Promise<boolean>;
    delete: (category: string, scope: 'global' | 'local') => Promise<boolean>;
    ensureMeta: (scope: 'global' | 'local') => Promise<MemoryMetaFile>;
    listEpisodes: (scope: 'global' | 'local') => Promise<MemoryEpisode[]>;
    addEpisode: (episode: MemoryEpisode, scope: 'global' | 'local') => Promise<boolean>;
    upsertEpisode: (episode: MemoryEpisode, scope: 'global' | 'local') => Promise<boolean>;
    deleteEpisode: (id: string, scope: 'global' | 'local') => Promise<boolean>;
  };
  writeFile: (directory: string, content: string) => Promise<boolean>;
  writeFilesToDirectory: (
    directory: string,
    files: Array<{ name: string; base64: string }>
  ) => Promise<{ ok: boolean; written: number; error?: string }>;
  readFilesFromDirectory: (
    directory: string,
    options: { extensions?: string[]; imageOnly?: boolean }
  ) => Promise<{
    ok: boolean;
    files: Array<{ name: string; size: number; lastModified: number; dataBase64: string }>;
    error?: string;
  }>;
  saveFileAs: (options: {
    suggestedName: string;
    mimeType?: string;
    base64: string;
  }) => Promise<{ canceled: boolean; filePath?: string }>;
  ensureDirectory: (dirPath: string) => Promise<boolean>;
  listFiles: (dirPath: string, extension?: string) => Promise<string[]>;
  getAllowedExtensions: () => Promise<string[] | null>;
  getPathForFile: (file: File) => string;
  setMenuBarIcon: (show: boolean) => Promise<boolean>;
  getMenuBarIconState: () => Promise<boolean>;
  setDockIcon: (show: boolean) => Promise<boolean>;
  getDockIconState: () => Promise<boolean>;
  getSetting: <K extends SettingKey>(key: K) => Promise<Settings[K]>;
  setSetting: <K extends SettingKey>(key: K, value: Settings[K]) => Promise<void>;
  frostedBackground: {
    get: () => Promise<FrostedBackgroundState>;
    read: () => Promise<FrostedBackgroundReadResult | null>;
    pick: () => Promise<PickFrostedBackgroundResult>;
    clear: () => Promise<FrostedBackgroundState>;
    setBuiltin: (builtin: FrostedBuiltinBackground) => Promise<FrostedBackgroundState>;
  };
  getSecretKey: () => Promise<string | null>;
  getAcpUrl: () => Promise<string | null>;
  restartBackend: () => Promise<{ ok: boolean; error?: string }>;
  /** 市场索引拉取统一走主进程（域名白名单 + 代理/直连双通道）。 */
  marketplaceFetch: (url: string) => Promise<{
    ok: boolean;
    status: number;
    body?: string;
    error?: string;
  }>;
  /** 市场安装根目录（appData/crane/extensions）。 */
  marketplaceInstallDir: () => Promise<string>;
  /** 市场一键安装：下载源文件并按需装依赖，返回落地目录。 */
  marketplaceInstall: (payload: MarketplaceInstallRequest) => Promise<MarketplaceInstallResult>;
  /** 云端市场索引 + 下架清单（主进程同步缓存）。 */
  marketplaceIndex: () => Promise<{
    index: MarketplaceIndex | null;
    stale: boolean;
    revoked: MarketplaceRevokedVersion[];
    baseUrl: string;
  }>;
  /** 账号投稿：主进程收集目录文件并附 Bearer 提交，渲染层不接触 token。 */
  marketplaceSubmit: (payload: {
    dir: string;
    id: string;
    name: string;
    version: string;
    title: string;
    description: string;
    author?: string;
    tags?: string[];
    cmd?: string;
    argsTemplate?: string[];
    installDeps?: boolean;
  }) => Promise<{ id: string; version: string; status: string }>;
  /** 订阅云端索引更新广播（revision 变化时触发）。 */
  onMarketplaceUpdated: (listener: (indexVersion: number) => void) => () => void;
  skills: {
    listDisabled: () => Promise<
      Array<{ name: string; description: string; global: boolean; dir: string }>
    >;
    setEnabled: (
      skillPath: string,
      enabled: boolean,
      meta?: { name?: string; description?: string; global?: boolean }
    ) => Promise<{ ok: boolean }>;
  };
  preview: {
    read: (
      filePath: string,
      baseDir?: string
    ) => Promise<{
      kind: string;
      path: string;
      text?: string;
      dataUrl?: string;
      language?: string;
      message?: string;
    }>;
    open: (filePath: string) => Promise<string>;
    showInFolder: (filePath: string, baseDir?: string) => Promise<string>;
    contextMenu: (
      filePath: string,
      baseDir: string | undefined,
      labels: { openFolder?: string; openFile?: string }
    ) => Promise<void>;
    pdfAction: (request: {
      action: 'watermark' | 'split' | 'merge';
      filePath: string;
      text?: string;
      opacity?: number;
      size?: number;
      everyPage?: boolean;
      ranges?: string[];
    }) => Promise<{ ok: boolean; message: string; outputs?: string[] }>;
  };
  windowControls: {
    minimize: () => void;
    maximizeToggle: () => void;
    close: () => void;
  };
  /**
   * Minimal Remote Host diagnostics/control surface. P0 intentionally does not
   * ship a full settings UI; callers read status and may enable/revoke.
   */
  remoteHost: {
    status: () => Promise<RemoteHostStatusView>;
    workspaceRoots: () => Promise<string[]>;
    account: () => Promise<RemoteHostAccountView>;
    configure: (patch: RemoteHostConfigureView) => Promise<RemoteHostStatusView>;
    login: (input: RemoteHostLoginView) => Promise<RemoteHostStatusView>;
    revoke: () => Promise<RemoteHostStatusView>;
    restart: () => Promise<RemoteHostStatusView>;
    onStatus: (callback: (status: RemoteHostStatusView) => void) => () => void;
    onWorkspaceRoots: (callback: (roots: string[]) => void) => () => void;
  };
  account: {
    status: () => Promise<AccountStatusView>;
    modelCatalog: () => Promise<AccountModelCatalogView | null>;
    login: (input: {
      email: string;
      password: string;
      mode?: 'login' | 'register';
    }) => Promise<AccountStatusView>;
    logout: () => Promise<AccountStatusView>;
    onStatus: (callback: (status: AccountStatusView) => void) => () => void;
  };
  screenshot: {
    /** Frozen-frame payload for the overlay window that is asking. */
    getPayload: () => Promise<ScreenshotDisplayPayload | null>;
    onPayload: (
      callback: (payload: ScreenshotDisplayPayload | null) => void
    ) => () => void;
    ready: () => void;
    /** Send the cropped image back for clipboard/save handling. */
    complete: (
      request: ScreenshotCompleteRequest
    ) => Promise<{ ok: boolean; error?: string; filePath?: string }>;
    /** Close every overlay without saving. */
    cancel: () => void;
    /** Ask the main process which OS window is under a point in the overlay. */
    windowAt: (
      x: number,
      y: number
    ) => Promise<{ x: number; y: number; width: number; height: number; title: string } | null>;
    /** Ask the main process to start a capture (used by the app menu / buttons). */
    start: () => void;
  };
  setWakelock: (enable: boolean) => Promise<boolean>;
  getWakelockState: () => Promise<boolean>;
  setSpellcheck: (enable: boolean) => Promise<boolean>;
  getSpellcheckState: () => Promise<boolean>;
  openNotificationsSettings: () => Promise<boolean>;
  isAnyWindowFocused: () => Promise<boolean>;
  getIsFullScreen: () => Promise<boolean>;
  onMouseBackButtonClicked: (callback: () => void) => void;
  offMouseBackButtonClicked: (callback: () => void) => void;
  on: (
    channel: string,
    callback: (event: Electron.IpcRendererEvent, ...args: unknown[]) => void
  ) => void;
  off: (
    channel: string,
    callback: (event: Electron.IpcRendererEvent, ...args: unknown[]) => void
  ) => void;
  emit: (channel: string, ...args: unknown[]) => void;
  broadcastThemeChange: (themeData: {
    mode: string;
    useSystemTheme: boolean;
    theme: string;
    tokensUpdated?: boolean;
  }) => void;
  openExternal: (url: string) => Promise<OpenExternalUrlResult>;
  // Update-related functions
  getVersion: () => string;
  checkForUpdates: () => Promise<{ updateInfo: unknown; error: string | null }>;
  downloadUpdate: () => Promise<{ success: boolean; error: string | null }>;
  installUpdate: () => Promise<{ success: boolean; error: string | null }>;
  restartApp: () => void;
  onUpdaterEvent: (callback: (event: UpdaterEvent) => void) => () => void;
  getUpdateState: () => Promise<{ updateAvailable: boolean; latestVersion?: string } | null>;
  getAutoDownloadDisabled: () => Promise<boolean>;
  // Recipe warning functions
  closeWindow: () => void;
  hasAcceptedRecipeBefore: (recipe: Recipe) => Promise<boolean>;
  recordRecipeHash: (recipe: Recipe) => Promise<boolean>;
  openDirectoryInExplorer: (directoryPath: string) => Promise<boolean>;
  launchApp: (app: GooseApp) => Promise<void>;
  refreshApp: (app: GooseApp) => Promise<void>;
  closeApp: (appName: string) => Promise<void>;
  exportAppExe: (options: {
    name: string;
    html: string;
  }) => Promise<{ canceled: boolean; filePath?: string; error?: string }>;
  addRecentDir: (dir: string) => Promise<boolean>;
  listRecentDirs: () => Promise<string[]>;
  listGitWorktreeDirs: (dir: string) => Promise<string[]>;
  getGitBranchInfo: (dir: string) => Promise<{ branch: string } | null>;
  listGitBranches: (dir: string) => Promise<string[]>;
  switchGitBranch: (dir: string, branch: string) => Promise<{ success: boolean; error?: string }>;
};

type AppConfigAPI = {
  get: (key: string) => unknown;
  getAll: () => Record<string, unknown>;
};

// 渲染层通用事件通道白名单：只允许订阅/触发主进程主动推送的具名事件。
// 新增主进程 -> 渲染层事件时必须把通道名加进来（大小写完全匹配）。
const allowedEventChannels = new Set([
  'system-resume',
  'account:models-updated',
  'fatal-error',
  'set-view',
  'new-chat',
  'focus-input',
  'set-initial-message',
  'theme-changed',
  'frosted-background-changed',
  'terminal-screen-changed',
  'add-extension',
  'find-command',
  'find-next',
  'find-previous',
  'use-selection-find',
  'mouse-back-button-clicked',
  'toggle-navigation',
  'fullscreen-change',
]);

const isAllowedEventChannel = (channel: string): boolean =>
  allowedEventChannels.has(channel);

const electronAPI: ElectronAPI = {
  platform: process.platform,
  arch: process.arch,
  reactReady: () => ipcRenderer.send('react-ready'),
  getConfig: () => {
    if (!config || Object.keys(config).length === 0) {
      console.warn(
        'No config provided by main process. This may indicate an initialization issue.'
      );
    }
    return config;
  },
  directoryChooser: () => ipcRenderer.invoke('directory-chooser'),
  createChatWindow: (options?: CreateChatWindowOptions) =>
    ipcRenderer.send('create-chat-window', options || {}),
  logInfo: (txt: string) => ipcRenderer.send('logInfo', txt),
  showNotification: (data: NotificationData) => ipcRenderer.send('notify', data),
  showMessageBox: (options: MessageBoxOptions) => ipcRenderer.invoke('show-message-box', options),
  showSaveDialog: (options: SaveDialogOptions) => ipcRenderer.invoke('show-save-dialog', options),
  reloadApp: () => ipcRenderer.send('reload-app'),
  checkForOllama: () => ipcRenderer.invoke('check-ollama'),
  setCustomProviderVision: (
    providerId: string,
    vision: boolean | Record<string, boolean>
  ) => ipcRenderer.invoke('set-custom-provider-vision', providerId, vision),

  selectFileOrDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke('select-file-or-directory', defaultPath),
  selectImportSessionFile: () => ipcRenderer.invoke('select-import-session-file'),
  selectRecipeFile: () => ipcRenderer.invoke('select-recipe-file'),
  readGoosehints: () => ipcRenderer.invoke('read-goosehints'),
  writeGoosehints: (content: string) => ipcRenderer.invoke('write-goosehints', content),
  globalHints: {
    read: (file: 'hints' | 'agents') => ipcRenderer.invoke('globalHints:read', file),
    write: (file: 'hints' | 'agents', content: string) =>
      ipcRenderer.invoke('globalHints:write', file, content),
  },
  memory: {
    registerSessionDirectory: (directory: string) =>
      ipcRenderer.invoke('memory:registerSessionDirectory', directory),
    list: (scope: 'global' | 'local') => ipcRenderer.invoke('memory:list', scope),
    read: (category: string, scope: 'global' | 'local') =>
      ipcRenderer.invoke('memory:read', category, scope),
    write: (category: string, scope: 'global' | 'local', content: string) =>
      ipcRenderer.invoke('memory:write', category, scope, content),
    delete: (category: string, scope: 'global' | 'local') =>
      ipcRenderer.invoke('memory:delete', category, scope),
    ensureMeta: (scope: 'global' | 'local') => ipcRenderer.invoke('memory:ensureMeta', scope),
    listEpisodes: (scope: 'global' | 'local') =>
      ipcRenderer.invoke('memory:listEpisodes', scope),
    addEpisode: (episode: MemoryEpisode, scope: 'global' | 'local') =>
      ipcRenderer.invoke('memory:addEpisode', episode, scope),
    upsertEpisode: (episode: MemoryEpisode, scope: 'global' | 'local') =>
      ipcRenderer.invoke('memory:upsertEpisode', episode, scope),
    deleteEpisode: (id: string, scope: 'global' | 'local') =>
      ipcRenderer.invoke('memory:deleteEpisode', id, scope),
  },
  writeFile: (filePath: string, content: string) =>
    ipcRenderer.invoke('write-file', filePath, content),
  writeFilesToDirectory: (directory: string, files: Array<{ name: string; base64: string }>) =>
    ipcRenderer.invoke('write-files-to-directory', directory, files),
  readFilesFromDirectory: (
    directory: string,
    options: { extensions?: string[]; imageOnly?: boolean }
  ) => ipcRenderer.invoke('read-files-from-directory', directory, options),
  saveFileAs: (options: { suggestedName: string; mimeType?: string; base64: string }) =>
    ipcRenderer.invoke('save-file-as', options),
  ensureDirectory: (dirPath: string) => ipcRenderer.invoke('ensure-directory', dirPath),
  listFiles: (dirPath: string, extension?: string) =>
    ipcRenderer.invoke('list-files', dirPath, extension),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  getAllowedExtensions: () => ipcRenderer.invoke('get-allowed-extensions'),
  setMenuBarIcon: (show: boolean) => ipcRenderer.invoke('set-menu-bar-icon', show),
  getMenuBarIconState: () => ipcRenderer.invoke('get-menu-bar-icon-state'),
  setDockIcon: (show: boolean) => ipcRenderer.invoke('set-dock-icon', show),
  getDockIconState: () => ipcRenderer.invoke('get-dock-icon-state'),
  getSetting: async <K extends SettingKey>(key: K): Promise<Settings[K]> => {
    try {
      // Check for localStorage value first (lazy migration)
      const localStorageKey = localStorageKeyMap[key];
      if (localStorageKey) {
        const rawValue = localStorage.getItem(localStorageKey);
        if (rawValue !== null) {
          const parsed = parseLocalStorageValue(key, rawValue);
          if (parsed !== null) {
            return parsed;
          }
        }
      }
      return await ipcRenderer.invoke('get-setting', key);
    } catch (error) {
      console.error(`Failed to get setting '${key}', using default`, error);
      return defaultSettings[key];
    }
  },
  setSetting: async <K extends SettingKey>(key: K, value: Settings[K]): Promise<void> => {
    // Clear any localStorage version when writing
    const localStorageKey = localStorageKeyMap[key];
    if (localStorageKey) {
      localStorage.removeItem(localStorageKey);
    }
    return ipcRenderer.invoke('set-setting', key, value);
  },
  frostedBackground: {
    get: () => ipcRenderer.invoke('frosted-background:get'),
    read: () => ipcRenderer.invoke('frosted-background:read'),
    pick: () => ipcRenderer.invoke('frosted-background:pick'),
    clear: () => ipcRenderer.invoke('frosted-background:clear'),
    setBuiltin: (builtin: FrostedBuiltinBackground) =>
      ipcRenderer.invoke('frosted-background:set-builtin', builtin),
  },
  getSecretKey: () => ipcRenderer.invoke('get-secret-key'),
  getAcpUrl: () => ipcRenderer.invoke('get-acp-url'),
  restartBackend: () => ipcRenderer.invoke('restart-backend'),
  marketplaceFetch: (url: string) => ipcRenderer.invoke('marketplace:fetch', url),
  marketplaceInstallDir: () => ipcRenderer.invoke('marketplace:install-dir'),
  marketplaceInstall: (payload: MarketplaceInstallRequest) =>
    ipcRenderer.invoke('marketplace:install', payload),
  marketplaceIndex: () => ipcRenderer.invoke('marketplace:index'),
  marketplaceSubmit: (payload: unknown) => ipcRenderer.invoke('marketplace:submit', payload),
  onMarketplaceUpdated: (listener: (indexVersion: number) => void) => {
    const wrapped = (_event: unknown, indexVersion: number) => listener(indexVersion);
    ipcRenderer.on('marketplace:updated', wrapped);
    return () => ipcRenderer.removeListener('marketplace:updated', wrapped);
  },
  skills: {
    listDisabled: () => ipcRenderer.invoke('skills:list-disabled'),
    setEnabled: (
      skillPath: string,
      enabled: boolean,
      meta?: { name?: string; description?: string; global?: boolean }
    ) => ipcRenderer.invoke('skills:set-enabled', skillPath, enabled, meta),
  },
  preview: {
    read: (filePath: string, baseDir?: string) =>
      ipcRenderer.invoke('preview:read', filePath, baseDir),
    open: (filePath: string) => ipcRenderer.invoke('preview:open', filePath),
    showInFolder: (filePath: string, baseDir?: string) =>
      ipcRenderer.invoke('preview:show-in-folder', filePath, baseDir),
    contextMenu: (filePath, baseDir, labels) =>
      ipcRenderer.invoke('preview:context-menu', filePath, baseDir, labels),
    pdfAction: (request: {
      action: 'watermark' | 'split' | 'merge';
      filePath: string;
      text?: string;
      opacity?: number;
      size?: number;
      everyPage?: boolean;
      ranges?: string[];
    }) => ipcRenderer.invoke('preview:pdf-action', request),
  },
  windowControls: {
    minimize: () => ipcRenderer.send('window-controls:minimize'),
    maximizeToggle: () => ipcRenderer.send('window-controls:maximize-toggle'),
    close: () => ipcRenderer.send('window-controls:close'),
  },
  remoteHost: {
    status: () => ipcRenderer.invoke('remote-host:status'),
    workspaceRoots: () => ipcRenderer.invoke('remote-host:workspace-roots'),
    account: () => ipcRenderer.invoke('remote-host:account'),
    configure: (patch) => ipcRenderer.invoke('remote-host:configure', patch),
    login: (input) => ipcRenderer.invoke('remote-host:login', input),
    revoke: () => ipcRenderer.invoke('remote-host:revoke'),
    restart: () => ipcRenderer.invoke('remote-host:restart'),
    onStatus: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: RemoteHostStatusView) =>
        callback(status);
      ipcRenderer.on('remote-host:status', listener);
      return () => ipcRenderer.removeListener('remote-host:status', listener);
    },
    onWorkspaceRoots: (callback: (roots: string[]) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, roots: string[]) => callback(roots);
      ipcRenderer.on('remote-host:workspace-roots', listener);
      return () => ipcRenderer.removeListener('remote-host:workspace-roots', listener);
    },
  },
  account: {
    status: () => ipcRenderer.invoke('account:status'),
    modelCatalog: () => ipcRenderer.invoke('account:model-catalog'),
    login: (input) => ipcRenderer.invoke('account:login', input),
    logout: () => ipcRenderer.invoke('account:logout'),
    onStatus: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: AccountStatusView) =>
        callback(status);
      ipcRenderer.on('account:status', listener);
      return () => ipcRenderer.removeListener('account:status', listener);
    },
  },
  screenshot: {
    getPayload: () => ipcRenderer.invoke('screenshot:get-payload'),
    onPayload: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: ScreenshotDisplayPayload | null) =>
        callback(payload);
      ipcRenderer.on('screenshot:payload', listener);
      return () => ipcRenderer.removeListener('screenshot:payload', listener);
    },
    ready: () => ipcRenderer.send('screenshot:ready'),
    complete: (request) => ipcRenderer.invoke('screenshot:complete', request),
    cancel: () => ipcRenderer.send('screenshot:cancel'),
    start: () => ipcRenderer.send('screenshot:start'),
    windowAt: (x: number, y: number) => ipcRenderer.invoke('screenshot:window-at', { x, y }),
  },
  setWakelock: (enable: boolean) => ipcRenderer.invoke('set-wakelock', enable),
  getWakelockState: () => ipcRenderer.invoke('get-wakelock-state'),
  setSpellcheck: (enable: boolean) => ipcRenderer.invoke('set-spellcheck', enable),
  getSpellcheckState: () => ipcRenderer.invoke('get-spellcheck-state'),
  openNotificationsSettings: () => ipcRenderer.invoke('open-notifications-settings'),
  isAnyWindowFocused: () => ipcRenderer.invoke('is-any-window-focused'),
  getIsFullScreen: () => ipcRenderer.invoke('get-is-fullscreen'),
  onMouseBackButtonClicked: (callback: () => void) => {
    // Wrapper that ignores the event parameter.
    const wrappedCallback = (_event: Electron.IpcRendererEvent) => callback();
    ipcRenderer.on('mouse-back-button-clicked', wrappedCallback);
    return wrappedCallback;
  },
  offMouseBackButtonClicked: (callback: () => void) => {
    ipcRenderer.removeListener('mouse-back-button-clicked', callback);
  },
  on: (
    channel: string,
    callback: (event: Electron.IpcRendererEvent, ...args: unknown[]) => void
  ) => {
    if (!isAllowedEventChannel(channel)) {
      console.warn(`[preload] Rejected event channel subscription: ${channel}`);
      return;
    }
    ipcRenderer.on(channel, callback);
  },
  off: (
    channel: string,
    callback: (event: Electron.IpcRendererEvent, ...args: unknown[]) => void
  ) => {
    if (!isAllowedEventChannel(channel)) {
      console.warn(`[preload] Rejected event channel unsubscription: ${channel}`);
      return;
    }
    ipcRenderer.off(channel, callback);
  },
  emit: (channel: string, ...args: unknown[]) => {
    if (!isAllowedEventChannel(channel)) {
      console.warn(`[preload] Rejected event channel emission: ${channel}`);
      return;
    }
    ipcRenderer.emit(channel, ...args);
  },
  broadcastThemeChange: (themeData: {
    mode: string;
    useSystemTheme: boolean;
    theme: string;
    tokensUpdated?: boolean;
  }) => {
    ipcRenderer.send('broadcast-theme-change', themeData);
  },
  openExternal: (url: string): Promise<OpenExternalUrlResult> => {
    return ipcRenderer.invoke('open-external', url);
  },
  getVersion: (): string => {
    return config.GOOSE_VERSION || ipcRenderer.sendSync('get-app-version') || '';
  },
  checkForUpdates: (): Promise<{ updateInfo: unknown; error: string | null }> => {
    return ipcRenderer.invoke('check-for-updates');
  },
  downloadUpdate: (): Promise<{ success: boolean; error: string | null }> => {
    return ipcRenderer.invoke('download-update');
  },
  installUpdate: (): Promise<{ success: boolean; error: string | null }> => {
    return ipcRenderer.invoke('install-update');
  },
  restartApp: (): void => {
    ipcRenderer.send('restart-app');
  },
  onUpdaterEvent: (callback: (event: UpdaterEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: UpdaterEvent) => callback(data);
    ipcRenderer.on('updater-event', listener);
    return () => ipcRenderer.removeListener('updater-event', listener);
  },
  getUpdateState: (): Promise<{ updateAvailable: boolean; latestVersion?: string } | null> => {
    return ipcRenderer.invoke('get-update-state');
  },
  getAutoDownloadDisabled: (): Promise<boolean> => {
    return ipcRenderer.invoke('get-auto-download-disabled');
  },
  closeWindow: () => ipcRenderer.send('close-window'),
  hasAcceptedRecipeBefore: (recipe: Recipe) =>
    ipcRenderer.invoke('has-accepted-recipe-before', recipe),
  recordRecipeHash: (recipe: Recipe) => ipcRenderer.invoke('record-recipe-hash', recipe),
  openDirectoryInExplorer: (directoryPath: string) =>
    ipcRenderer.invoke('open-directory-in-explorer', directoryPath),
  launchApp: (app: GooseApp) => ipcRenderer.invoke('launch-app', app),
  refreshApp: (app: GooseApp) => ipcRenderer.invoke('refresh-app', app),
  closeApp: (appName: string) => ipcRenderer.invoke('close-app', appName),
  exportAppExe: (options: { name: string; html: string }) =>
    ipcRenderer.invoke('export-app-exe', options),
  addRecentDir: (dir: string) => ipcRenderer.invoke('add-recent-dir', dir),
  listRecentDirs: () => ipcRenderer.invoke('list-recent-dirs'),
  listGitWorktreeDirs: (dir: string) => ipcRenderer.invoke('list-git-worktree-dirs', dir),
  getGitBranchInfo: (dir: string) => ipcRenderer.invoke('get-git-branch-info', dir),
  listGitBranches: (dir: string) => ipcRenderer.invoke('list-git-branches', dir),
  switchGitBranch: (dir: string, branch: string) =>
    ipcRenderer.invoke('switch-git-branch', dir, branch),
};

function getAppLocale(): unknown {
  try {
    return ipcRenderer.sendSync('get-app-locale') ?? config.GOOSE_LOCALE;
  } catch {
    return config.GOOSE_LOCALE;
  }
}

function getBootTheme(): 'light' | 'dark' | 'frosted' | null {
  try {
    const theme = ipcRenderer.sendSync('get-boot-theme');
    return theme === 'light' || theme === 'dark' || theme === 'frosted' ? theme : null;
  } catch {
    return null;
  }
}

const appConfigAPI: AppConfigAPI = {
  get: (key: string) => {
    if (key === 'BOOT_THEME') return getBootTheme();
    return key === 'GOOSE_LOCALE' ? getAppLocale() : config[key];
  },
  getAll: () => ({ ...config, GOOSE_LOCALE: getAppLocale() }),
};

// Expose the APIs
contextBridge.exposeInMainWorld('electron', electronAPI);
contextBridge.exposeInMainWorld('appConfig', appConfigAPI);

// Type declaration for TypeScript
declare global {
  interface Window {
    electron: ElectronAPI;
    appConfig: AppConfigAPI;
  }
}
