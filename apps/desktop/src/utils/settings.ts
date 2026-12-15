import type { FrostedBackgroundSetting } from '../types/frostedBackground';

export type RecentModel = {
  provider: string;
  model: string;
};

export interface ExternalBackendConfig {
  enabled: boolean;
  url: string;
  secret: string;
  certFingerprint?: string;
  workingDir?: string;
}

export interface KeyboardShortcuts {
  focusWindow: string | null;
  quickLauncher: string | null;
  screenshot: string | null;
  newChat: string | null;
  newChatWindow: string | null;
  openDirectory: string | null;
  settings: string | null;
  find: string | null;
  findNext: string | null;
  findPrevious: string | null;
  alwaysOnTop: string | null;
  toggleNavigation: string | null;
}

export type DefaultKeyboardShortcuts = {
  [K in keyof KeyboardShortcuts]: string;
};

// prettier-ignore
export type LanguageSetting =
  | 'system' | 'en' | 'es' | 'fr' | 'de' | 'it' | 'pt' | 'nl' | 'id' | 'ms' | 'vi'
  | 'hi' | 'ja' | 'ko' | 'ru' | 'tr' | 'zh-CN' | 'zh-TW';

export type ShowThinking = 'always' | 'collapsed' | 'never';

export interface RemoteHostSettings {
  enabled: boolean;
  /** Remote coordinator base URL, e.g. https://remote.example.com */
  baseUrl: string;
  deviceName: string;
  /** Absolute directories that a Remote Client may address. */
  workspaceRoots: string[];
}

export interface MarketplaceSettings {
  /** Crane 云端市场服务地址，例如 https://hermix.cssso.com；空表示未配置。 */
  baseUrl: string;
}

export interface Settings {
  // Desktop app settings
  showMenuBarIcon: boolean;
  disableAutoDownload: boolean;
  showDockIcon: boolean;
  enableWakelock: boolean;
  enableNotifications: boolean;
  spellcheckEnabled: boolean;
  // Key is kept as `externalGoosed` for backward compat with persisted user settings.
  externalGoosed: ExternalBackendConfig;
  globalShortcut?: string | null;
  keyboardShortcuts: KeyboardShortcuts;

  // UI preferences (migrated from localStorage)
  theme: 'dark' | 'light' | 'frosted';
  useSystemTheme: boolean;
  /** 磨砂主题下是否用终端屏替代中间栏的消息输出。 */
  terminalScreenEnabled: boolean;
  frostedBackground: FrostedBackgroundSetting;
  language: LanguageSetting;
  responseStyle: string;
  seenAnnouncementIds: string[];
  recentModels: RecentModel[];
  showThinking: ShowThinking;
  autoSaveEpisodes: boolean;
  memoryExpiryDays: number;
  hideWindowOnScreenshot: boolean;
  remoteHost: RemoteHostSettings;
  marketplace: MarketplaceSettings;
}

export type SettingKey = keyof Settings;

export const defaultKeyboardShortcuts: DefaultKeyboardShortcuts = {
  focusWindow: 'CommandOrControl+Alt+G',
  quickLauncher: 'CommandOrControl+Alt+Shift+G',
  screenshot: 'CommandOrControl+Shift+A',
  newChat: 'CommandOrControl+T',
  newChatWindow: 'CommandOrControl+N',
  openDirectory: 'CommandOrControl+O',
  settings: 'CommandOrControl+,',
  find: 'CommandOrControl+F',
  findNext: 'CommandOrControl+G',
  findPrevious: 'CommandOrControl+Shift+G',
  alwaysOnTop: 'CommandOrControl+Shift+T',
  toggleNavigation: 'CommandOrControl+/',
};

export const defaultSettings: Settings = {
  // Desktop app settings
  showMenuBarIcon: true,
  disableAutoDownload: false,
  showDockIcon: true,
  enableWakelock: false,
  enableNotifications: true,
  spellcheckEnabled: true,
  // Spread-copy so consumers mutating their shortcuts object cannot pollute
  // the shared defaults (values are all string|null, a shallow copy suffices).
  keyboardShortcuts: { ...defaultKeyboardShortcuts },
  externalGoosed: {
    enabled: false,
    url: '',
    secret: '',
  },

  // UI preferences
  theme: 'light',
  useSystemTheme: true,
  terminalScreenEnabled: false,
  frostedBackground: { mode: 'default', builtin: 'rain' },
  language: 'zh-CN',
  responseStyle: 'concise',
  seenAnnouncementIds: [],
  recentModels: [],
  showThinking: 'collapsed',
  autoSaveEpisodes: false,
  memoryExpiryDays: 30,
  hideWindowOnScreenshot: false,
  remoteHost: {
    enabled: false,
    baseUrl: '',
    deviceName: 'Crane Desktop',
    workspaceRoots: [],
  },
  marketplace: {
    baseUrl: '',
  },
};

// Electron accelerator 的合法形态：若干修饰键（大小写不敏感）+ 一个键。
// 这里只做"能安全交给 globalShortcut / MenuItem"的结构校验，不做完整语法
// 复刻；非法持久化值（手改 / 损坏的 settings.json）在 getKeyboardShortcuts
// 里回退为默认值，避免菜单构建时抛错导致应用起不来。
const ACCELERATOR_MODIFIERS = new Set([
  'commandorcontrol',
  'cmdorctrl',
  'command',
  'cmd',
  'control',
  'ctrl',
  'meta',
  'super',
  'altgr',
  'alt',
  'option',
  'shift',
]);

// 单键：F1-F24、小键盘、命名键，或任意单字符键。
const ACCELERATOR_KEY_PATTERN = /^(?:F(?:[1-9]|1[0-9]|2[0-4])|Num(?:[0-9]|add|sub|mult|div|decimal)|Space|Tab|CapsLock|NumLock|ScrollLock|Backspace|Delete|Insert|Return|Enter|Up|Down|Left|Right|Home|End|PageUp|PageDown|Escape|Esc|VolumeUp|VolumeDown|VolumeMute|MediaNextTrack|MediaPreviousTrack|MediaPlayPause|MediaStop|PrintScreen|.)$/i;

export function isValidElectronAccelerator(accelerator: string | null | undefined): boolean {
  if (typeof accelerator !== 'string' || accelerator.length === 0) {
    return false;
  }
  const parts = accelerator.split('+').map((part) => part.trim());
  if (parts.some((part) => part.length === 0)) {
    return false;
  }
  const key = parts.pop();
  if (!key || ACCELERATOR_MODIFIERS.has(key.toLowerCase())) {
    return false;
  }
  if (parts.some((modifier) => !ACCELERATOR_MODIFIERS.has(modifier.toLowerCase()))) {
    return false;
  }
  return ACCELERATOR_KEY_PATTERN.test(key);
}

/** 把持久化的快捷键归一：null（显式禁用）保留，非法字符串回退默认值。 */
function sanitizeKeyboardShortcuts(shortcuts: KeyboardShortcuts): KeyboardShortcuts {
  const result: KeyboardShortcuts = { ...defaultKeyboardShortcuts };
  for (const key of Object.keys(defaultKeyboardShortcuts) as Array<
    keyof typeof defaultKeyboardShortcuts
  >) {
    const value = shortcuts[key];
    if (value === null) {
      result[key] = null;
    } else if (typeof value === 'string' && isValidElectronAccelerator(value)) {
      result[key] = value;
    }
  }
  return result;
}

export function getKeyboardShortcuts(settings: Settings): KeyboardShortcuts {
  if (!settings.keyboardShortcuts && settings.globalShortcut !== undefined) {
    const focusShortcut = settings.globalShortcut;
    let launcherShortcut: string | null = null;

    if (focusShortcut) {
      if (focusShortcut.includes('Shift')) {
        launcherShortcut = focusShortcut;
      } else {
        launcherShortcut = focusShortcut.replace(/\+([Gg])$/, '+Shift+$1');
      }
    }

    return sanitizeKeyboardShortcuts({
      ...defaultKeyboardShortcuts,
      focusWindow: focusShortcut,
      quickLauncher: launcherShortcut,
    });
  }
  return sanitizeKeyboardShortcuts({ ...defaultKeyboardShortcuts, ...settings.keyboardShortcuts });
}
