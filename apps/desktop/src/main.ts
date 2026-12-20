import type { IpcMainInvokeEvent, OpenDialogOptions, OpenDialogReturnValue } from 'electron';
import {
  app,
  App,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  MenuItem,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import { pathToFileURL, fileURLToPath, format as formatUrl, URLSearchParams } from 'node:url';
import { fetchAllowlistContent, parseAllowlistCommands } from './allowlistFetcher';
import {
  fetchMarketplaceText,
  type NamedFetcher,
} from './marketplaceFetch';
import { installMarketplacePackage } from './marketplaceInstall';
import { MarketplaceSync, fetchRevoked } from './marketplaceSync';
import {
  buildSubmission,
  collectExtensionFiles,
  submitToCloud,
} from './marketplaceSubmit';
import { Buffer } from 'node:buffer';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import started from 'electron-squirrel-startup';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn, execFile } from 'child_process';
import { connectRemoteBackend } from './remoteBackends';
import { installBackendCertificateVerifiers } from './backendCertificateVerifier';
import { configureProxy } from './proxy';
import { startGooseServe } from './gooseServe';
import { getLoginShellPath } from './loginShellPath';
import { GooseServeLeaseRegistry, type GooseServeLease } from './gooseServeLeaseRegistry';
import { RemoteHostRuntime } from './remoteHostRuntime';
import {
  ACCOUNT_PROVIDER_NAME,
  readAcpDefaults,
  removeAccountProvider,
  syncAccountProvider,
  writeCustomProviderVision,
} from './accountProvider';
import { createLogger as createRemoteHostLogger } from './remote-host/logger';
import { normalizeAcpHttpBaseUrl } from './acp/url';
import { expandTilde, sanitizeGoosePathRoot } from './utils/pathUtils';
import {
  defaultFileScanRoot,
  isPathInsideAny,
  isSafePreviewOpenExtension,
  normalizePathKey,
} from './utils/rendererPathPolicy';
import log from './utils/logger';
import { ensureWinShims } from './utils/winShims';
import { addRecentDir, loadRecentDirs } from './utils/recentDirs';
import { formatAppName, errorMessage, formatErrorForLogging } from './utils/conversionUtils';
import { isRetiredGooseChatApp } from './utils/retiredApps';
import type { Settings, SettingKey } from './utils/settings';
import type {
  FrostedBackgroundReadResult,
  FrostedBackgroundSetting,
  FrostedBackgroundState,
  FrostedBuiltinBackground,
  PickFrostedBackgroundResult,
} from './types/frostedBackground';
import { getMainDialogStrings } from './mainDialogStrings';
import { defaultSettings, getKeyboardShortcuts } from './utils/settings';
import * as crypto from 'crypto';
import windowStateKeeper from 'electron-window-state';
import {
  getUpdateAvailable,
  registerUpdateIpcHandlers,
  setAutoDownloadDisabled,
  setUpdaterLocale,
  setTrayRef,
  setupAutoUpdater,
  updateTrayMenu,
} from './utils/autoUpdater';
import { UPDATES_ENABLED } from './updates';
import './utils/gitBranchIpc';
import './utils/recipeHash';
import type { GooseApp } from './types/apps';
import installExtension, { REACT_DEVELOPER_TOOLS } from 'electron-devtools-installer';
import { openExternalUrl } from './utils/openExternalUrl';
import { buildCSP, leaseBackendOrigin, shouldApplyRendererCsp } from './utils/csp';
import { resolveWorkingDir } from './utils/workingDir';
import {
  DesktopFileAccess,
  isAuthorizedFileAccessRequest,
  readSelectedRecipe,
} from './desktopFileAccess';
import { getCraneConfigRoot, MemoryAccess, type MemoryScope } from './memoryAccess';
import { HintsFileAccess } from './hintsFileAccess';
import { runPdfAction, type PdfActionRequest } from './previewPdfActions';
import { GlobalHintsFileAccess, type GlobalHintsFile } from './globalHintsFileAccess';
import type { MemoryEpisode } from './utils/memoryEpisodes';
import { getTrayIconFilename, getWindowIconFilename, resolveIconPath } from './utils/windowIcon';
import {
  initScreenshotController,
  startScreenshotCapture,
  isScreenshotWindow,
  warmUpScreenshotCapture,
  prewarmScreenshotOverlays,
} from './screenshot/main';

const FROSTED_BACKGROUND_MAX_BYTES = 200 * 1024 * 1024;
const FROSTED_BACKGROUND_EXTENSIONS = new Set(['.mp4', '.webm', '.m4v']);

// 图标目录候选（按优先级）：打包后 extraResource 落在 resources/images；
// 开发态是 src/images。`__dirname/../images` 仅作兜底。
const iconDirs = () =>
  [
    process.resourcesPath ? path.join(process.resourcesPath, 'images') : '',
    path.join(app.getAppPath(), 'src', 'images'),
    path.join(__dirname, '../images'),
    path.join(process.cwd(), 'src', 'images'),
  ].filter(Boolean);

const windowIconPath = resolveIconPath(getWindowIconFilename(process.platform), iconDirs());

function shouldSetupUpdater(): boolean {
  // Setup updater if either the flag is enabled OR dev updates are enabled
  return UPDATES_ENABLED || process.env.ENABLE_DEV_UPDATES === 'true';
}

// =======================================================================
// Native menu localization
// -----------------------------------------------------------------------
// Electron's main process can't use react-intl (which runs in the renderer),
// so the native menu bar is translated here with a small hand-maintained
// dictionary. Only Simplified Chinese is filled in right now; other locales
// fall through to the original English labels. Keep the keys in sync with
// the raw label strings used below.
// =======================================================================

const MENU_TRANSLATIONS_ZH_CN: Record<string, string> = {
  // Top-level
  File: '文件',
  Edit: '编辑',
  View: '视图',
  Window: '窗口',
  Help: '帮助',
  // Context menu
  'Add to dictionary': '添加到词典',
  Cut: '剪切',
  Copy: '复制',
  Paste: '粘贴',
  // Crane-added items
  'New Window': '新建窗口',
  Settings: '设置',
  'Find…': '查找…',
  'Find Next': '查找下一个',
  'Find Previous': '查找上一个',
  'Use Selection for Find': '用所选内容查找',
  Find: '查找',
  'New Chat': '新建聊天',
  'New Chat Window': '新建聊天窗口',
  'Open Directory...': '打开目录…',
  'Recent Directories': '最近的目录',
  'Focus Crane Window': '聚焦 Crane 窗口',
  'Quick Launcher': '快速启动器',
  Screenshot: '截图',
  'Always on Top': '窗口置顶',
  'Toggle Navigation': '切换导航',
  'About Crane': '关于 Crane',
  'Remote Host Status': '远程主机状态',
  // Electron's default role-based labels we want to translate as well.
  // (The menu role itself still provides the correct behaviour; only the
  // display string is overridden.)
  Undo: '撤销',
  Redo: '重做',
  'Select All': '全选',
  Delete: '删除',
  Speech: '语音',
  Reload: '重新加载',
  'Force Reload': '强制重新加载',
  'Toggle Developer Tools': '切换开发者工具',
  'Actual Size': '实际大小',
  'Reset Zoom': '重置缩放',
  'Zoom In': '放大',
  'Zoom Out': '缩小',
  'Toggle Full Screen': '切换全屏',
  'Toggle Fullscreen': '切换全屏',
  Minimize: '最小化',
  Close: '关闭',
  'Close Window': '关闭窗口',
  Quit: '退出',
  Exit: '退出',
  'Bring All to Front': '全部置于最前',
  'Emoji & Symbols': '表情符号',
  'Start Dictation…': '开始听写…',
  'Hide Crane': '隐藏 Crane',
  'Hide Others': '隐藏其他',
  'Show All': '全部显示',
  Services: '服务',
};

function detectMenuLocale(): string {
  return getConfiguredGooseLocale() ?? 'zh-CN';
}

/** Native dialogs and notifications in the main process use their own string table. */
function dialogT() {
  return getMainDialogStrings(detectMenuLocale());
}

function menuT(label: string): string {
  // Normalize underscores to hyphens so POSIX-style tags like "zh_CN" work.
  const lower = detectMenuLocale().replace(/_/g, '-').toLowerCase();
  const isTraditional = /^zh-(hant|tw|hk|mo)\b/.test(lower);
  const isSimplifiedChinese = !isTraditional && (lower === 'zh' || lower.startsWith('zh-'));
  if (isSimplifiedChinese) {
    return MENU_TRANSLATIONS_ZH_CN[label] ?? label;
  }
  return label;
}

/**
 * Recursively translate `label` on every item in the given menu, including nested submenus.
 * Electron's default application menu comes with English labels that are not otherwise
 * configurable, so we post-process them here before calling `Menu.setApplicationMenu`.
 */
function translateMenuLabels(items: MenuItem[]): void {
  for (const item of items) {
    if (item.label) {
      const translated = menuT(item.label);
      if (translated !== item.label) {
        // MenuItem.label is a writable property on the main-process side, even though
        // the TS type sometimes claims otherwise. Cast through unknown for safety.
        (item as unknown as { label: string }).label = translated;
      }
    }
    if (item.submenu && item.submenu.items) {
      translateMenuLabels(item.submenu.items);
    }
  }
}

// Settings management
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
const STARTUP_LOGS_DIR = path.join(app.getPath('userData'), 'logs', 'startup');
const validLanguageSettings = new Set<Settings['language']>([
  'system',
  'en',
  'es',
  'fr',
  'de',
  'it',
  'pt',
  'nl',
  'id',
  'ms',
  'vi',
  'hi',
  'ja',
  'ko',
  'ru',
  'tr',
  'zh-CN',
  'zh-TW',
]);

function isValidLanguageSetting(value: unknown): value is Settings['language'] {
  return typeof value === 'string' && validLanguageSettings.has(value as Settings['language']);
}

/**
 * 原子写文件：先写同目录 .tmp，再 rename 覆盖目标。
 * Windows 上 libuv 的 rename 对已存在目标保证覆盖语义；.tmp 崩溃残留可接受。
 */
function atomicWriteFileSync(file: string, data: string): void {
  const tmpFile = `${file}.tmp`;
  fsSync.writeFileSync(tmpFile, data);
  fsSync.renameSync(tmpFile, file);
}

function getSettings(): Settings {
  if (fsSync.existsSync(SETTINGS_FILE)) {
    let stored: Partial<Settings>;
    try {
      const data = fsSync.readFileSync(SETTINGS_FILE, 'utf8');
      stored = JSON.parse(data) as Partial<Settings>;
    } catch (err) {
      console.error('Failed to read settings.json, using defaults:', err);
      return defaultSettings;
    }
    return {
      ...defaultSettings,
      ...stored,
      // 旧版本把语言存成 'system'；现在产品默认中文，读取时就归一为 zh-CN。
      language: stored.language && stored.language !== 'system' ? stored.language : 'zh-CN',
      externalGoosed: {
        ...defaultSettings.externalGoosed,
        ...(stored.externalGoosed ?? {}),
      },
      keyboardShortcuts: {
        ...defaultSettings.keyboardShortcuts,
        ...(stored.keyboardShortcuts ?? {}),
      },
      remoteHost: {
        ...defaultSettings.remoteHost,
        ...(stored.remoteHost ?? {}),
      },
      marketplace: {
        ...defaultSettings.marketplace,
        ...(stored.marketplace ?? {}),
      },
      frostedBackground: {
        ...defaultSettings.frostedBackground,
        ...(stored.frostedBackground ?? {}),
      },
    };
  }
  return defaultSettings;
}

function updateSettings(modifier: (settings: Settings) => void): void {
  const settings = getSettings();
  modifier(settings);
  atomicWriteFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}

function frostedBackgroundDir(): string {
  return path.join(app.getPath('userData'), 'backgrounds');
}

function getFrostedBackgroundState(): FrostedBackgroundState {
  const setting = getSettings().frostedBackground;
  const builtin = setting.builtin ?? 'rain';
  if (setting.mode === 'custom' && setting.fileName) {
    const filePath = path.join(frostedBackgroundDir(), setting.fileName);
    try {
      if (fsSync.statSync(filePath).isFile()) {
        return { ...setting, builtin };
      }
    } catch {
      // File was moved/deleted outside Crane; fall back to the bundled video.
    }
  }
  return { mode: 'default', builtin };
}

function broadcastFrostedBackground(state: FrostedBackgroundState): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('frosted-background-changed', state);
    }
  }
}

function mimeTypeForBackground(fileName: string): string {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === '.webm') return 'video/webm';
  if (extension === '.m4v') return 'video/x-m4v';
  return 'video/mp4';
}

async function cleanupFrostedBackgroundFiles(): Promise<void> {
  const current = getSettings().frostedBackground;
  const keep = current.mode === 'custom' ? current.fileName : undefined;
  try {
    const entries = await fs.readdir(frostedBackgroundDir());
    await Promise.all(
      entries
        .filter((fileName) => fileName !== keep)
        .map((fileName) =>
          fs.rm(path.join(frostedBackgroundDir(), fileName), { force: true }).catch(() => {})
        )
    );
  } catch {
    // no backgrounds directory yet
  }
}

// 启动闪屏在页面脚本执行前就需要知道主题；用同步 IPC 读 settings.json，
// 避免 localStorage 与 Electron 设置不一致造成浅色/暗色闪一下。
ipcMain.on('get-boot-theme', (event) => {
  const settings = getSettings();
  const theme = settings.useSystemTheme
    ? nativeTheme.shouldUseDarkColors
      ? 'dark'
      : 'light'
    : settings.theme === 'light' || settings.theme === 'frosted'
      ? settings.theme
      : 'dark';
  event.returnValue = theme;
});

/**
 * 解析界面语言。产品默认简体中文：只有用户在设置里显式选了其它语言才切换，
 * 不再嗅探系统语言（与 src/i18n/index.ts 的默认策略保持一致）。
 * 'system' 是旧版本留下的取值，按中文处理。
 */
function getConfiguredGooseLocale(): string {
  const language = getSettings().language;
  if (isValidLanguageSetting(language) && language !== 'system') {
    return language;
  }

  if (process.env.GOOSE_LOCALE) {
    return process.env.GOOSE_LOCALE;
  }

  return 'zh-CN';
}

function listGitWorktreeDirs(dir: string): Promise<string[]> {
  return new Promise((resolve) => {
    if (!dir?.trim()) {
      resolve([]);
      return;
    }

    execFile(
      'git',
      [
        '-c',
        'safe.bareRepository=explicit',
        '-c',
        'core.fsmonitor=false',
        '-C',
        dir,
        'worktree',
        'list',
        '--porcelain',
      ],
      { timeout: 3000 },
      (error, stdout) => {
        if (error) {
          resolve([]);
          return;
        }

        const dirs = stdout
          .split('\n')
          .filter((line) => line.startsWith('worktree '))
          .map((line) => line.slice('worktree '.length).trim())
          .filter(Boolean)
          .filter((worktreeDir, index, allDirs) => allDirs.indexOf(worktreeDir) === index);

        resolve(dirs);
      }
    );
  });
}

if (started) app.quit();

// The installer's shortcuts carry this AppUserModelID (electron-builder appId). The running app
// must use the same one so Windows groups it with them on the taskbar and shows its notifications.
if (process.platform === 'win32') {
  // 必须与 electron-builder.nsis.yml 的 appId 一致（dev.crane.desktop）。用旧的
  // com.electron.goose 时，Windows 无法把运行窗口和快捷方式归到同一组，固定到任务栏后
  // 会出现一个没有图标的空白按钮。
  app.setAppUserModelId('dev.crane.desktop');
}

// Certificate trust for active backend leases. Renderer requests and
// main-process net.fetch both pin to the exact cert fingerprint. Each backend
// lease owns a trust record so old windows keep working after settings change.
interface BackendCertificateTrust {
  hostname: string;
  fingerprint: string | null;
}

interface BackendCertificateTrustRegistration {
  trust: BackendCertificateTrust;
  release: () => void;
}

const trustedBackendCertificates = new Set<BackendCertificateTrust>();

function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase();
}

function normalizeFingerprint(fp: string): string {
  if (fp.startsWith('sha256/')) {
    const b64 = fp.slice('sha256/'.length);
    const buf = Buffer.from(b64, 'base64');
    return Array.from(buf)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(':')
      .toUpperCase();
  }
  return fp.toUpperCase();
}

function trustBackendCertificate(
  hostname: string,
  fingerprint: string | null
): BackendCertificateTrustRegistration {
  const trust: BackendCertificateTrust = {
    hostname: normalizeHostname(hostname),
    fingerprint: fingerprint ? normalizeFingerprint(fingerprint) : null,
  };
  trustedBackendCertificates.add(trust);
  return {
    trust,
    release: () => {
      trustedBackendCertificates.delete(trust);
    },
  };
}

function getBackendCertificateTrusts(hostname: string): BackendCertificateTrust[] {
  const normalizedHostname = normalizeHostname(hostname);
  return [...trustedBackendCertificates].filter((trust) => trust.hostname === normalizedHostname);
}

function verifyBackendCertificate(hostname: string, fingerprint: string): boolean {
  const normalizedFingerprint = normalizeFingerprint(fingerprint);
  const trusts = getBackendCertificateTrusts(hostname);
  if (trusts.length === 0) {
    return false;
  }

  if (trusts.some((trust) => trust.fingerprint === normalizedFingerprint)) {
    return true;
  }

  const tofuTrust = trusts.find((trust) => trust.fingerprint === null);
  if (tofuTrust) {
    // TOFU: pin the certificate from the first successful handshake.
    tofuTrust.fingerprint = normalizedFingerprint;
    return true;
  }

  return false;
}

function isTrustedHost(hostname: string): boolean {
  return getBackendCertificateTrusts(hostname).length > 0;
}

// Renderer requests: pin to the exact cert once known.
app.on('certificate-error', (event, _webContents, url, _error, certificate, callback) => {
  const parsed = new URL(url);
  if (!isTrustedHost(parsed.hostname)) {
    callback(false);
    return;
  }

  event.preventDefault();
  callback(verifyBackendCertificate(parsed.hostname, certificate.fingerprint));
});

app.whenReady().then(() => {
  appConfig.GOOSE_LOCALE = getConfiguredGooseLocale();
});

app.whenReady().then(() => {
  void cleanupFrostedBackgroundFiles();
});

// Main-process net.fetch and renderer WebSockets: pin to the exact cert once known.
app.whenReady().then(() => {
  installBackendCertificateVerifiers(
    [session.defaultSession, session.fromPartition('persist:goose')],
    {
      has: isTrustedHost,
      verify: verifyBackendCertificate,
    }
  );
});

if (process.env.ENABLE_PLAYWRIGHT) {
  const debugPort = process.env.PLAYWRIGHT_DEBUG_PORT || '9222';
  console.log(`[Main] Enabling Playwright remote debugging on port ${debugPort}`);
  app.commandLine.appendSwitch('remote-debugging-port', debugPort);
}

// In development mode, force registration as the default protocol client
// In production, register normally
if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
  // Development mode - force registration
  console.log('[Main] Development mode: Forcing protocol registration for crane://');
  app.setAsDefaultProtocolClient('crane');

  if (process.platform === 'darwin') {
    try {
      // Reset the default handler to ensure dev version takes precedence
      spawn('open', ['-a', process.execPath, '--args', '--reset-protocol-handler', 'crane'], {
        detached: true,
        stdio: 'ignore',
      });
    } catch {
      console.warn('[Main] Could not reset protocol handler');
    }
  }
} else {
  // Production mode - normal registration
  app.setAsDefaultProtocolClient('crane');
}

// Apply single instance lock on Windows and Linux where it's needed for deep links
// macOS uses the 'open-url' event instead
let gotTheLock: boolean;
let openUrlHandledLaunch = false;
if (process.platform !== 'darwin') {
  gotTheLock = app.requestSingleInstanceLock();

  if (!gotTheLock) {
    app.quit();
  } else {
    app.on('second-instance', (_event, commandLine) => {
      const protocolUrl = commandLine.find((arg) => arg.startsWith('crane://'));
      if (protocolUrl) {
        const parsedUrl = new URL(protocolUrl);
        // If it's a bot/recipe URL, handle it directly by creating a new window
        if (parsedUrl.hostname === 'bot' || parsedUrl.hostname === 'recipe') {
          app.whenReady().then(async () => {
            const recentDirs = loadRecentDirs();
            const openDir = recentDirs.length > 0 ? recentDirs[0] : null;

            const deeplinkData = parseRecipeDeeplink(protocolUrl);
            const scheduledJobId = parsedUrl.searchParams.get('scheduledJob');

            await createChat(app, {
              dir: openDir || undefined,
              recipeDeeplink: deeplinkData?.config,
              scheduledJobId: scheduledJobId || undefined,
              recipeParameters: deeplinkData?.parameters,
            });
          });
          return; // Skip the rest of the handler
        }

        // Handle new-session URL by creating a fresh chat window
        if (parsedUrl.hostname === 'new-session') {
          app.whenReady().then(async () => {
            const recentDirs = loadRecentDirs();
            const openDir = recentDirs.length > 0 ? recentDirs[0] : null;
            const prompt = parsedUrl.searchParams.get('prompt') || undefined;
            await createChat(app, {
              dir: openDir || undefined,
              initialMessage: prompt,
              initialMessageNoAutoSubmit: prompt !== undefined,
            });
          });
          return;
        }

        if (parsedUrl.hostname === 'resume') {
          app.whenReady().then(async () => {
            const recentDirs = loadRecentDirs();
            const openDir = recentDirs.length > 0 ? recentDirs[0] : null;
            await createResumeChatWindow(parsedUrl, openDir || undefined);
          });
          return;
        }

        // For non-bot URLs, continue with normal handling
        handleProtocolUrl(protocolUrl, parsedUrl);
      }

      // Only focus existing regular windows for non-bot/recipe URLs
      const regularWindows = getRegularWindows();
      if (regularWindows.length > 0) {
        const mainWindow = regularWindows[0];
        if (mainWindow.isMinimized()) {
          mainWindow.restore();
        }
        mainWindow.focus();
      } else if (!protocolUrl) {
        app.whenReady().then(async () => {
          const recentDirs = loadRecentDirs();
          const openDir = recentDirs.length > 0 ? recentDirs[0] : null;
          await createChat(app, { dir: openDir || undefined });
        });
      }
    });
  }

  // Handle protocol URLs on Windows and Linux startup
  const protocolUrl = process.argv.find((arg) => arg.startsWith('crane://'));
  if (protocolUrl) {
    app.whenReady().then(async () => {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(protocolUrl);
      } catch (error) {
        log.warn('[Main] Ignoring invalid startup protocol URL:', errorMessage(error));
        return;
      }

      openUrlHandledLaunch = true;
      try {
        await handleProtocolUrl(protocolUrl, parsedUrl);
      } catch (error) {
        log.error('[Main] Failed to handle startup protocol URL:', errorMessage(error));
        if (BrowserWindow.getAllWindows().length === 0) {
          const { dirPath } = parseArgs();
          await createNewWindow(app, dirPath);
        }
      }
    });
  }
}

const pendingDeepLinks = new Map<number, string>();

function queuePendingDeepLink(windowId: number, url: string): void {
  if (pendingDeepLinks.get(windowId) === url) {
    return;
  }
  pendingDeepLinks.set(windowId, url);
}

const reactReadyWindows = new Set<number>();

function deliverExtensionDeepLink(url: string, targetWindow: BrowserWindow): void {
  if (!reactReadyWindows.has(targetWindow.id) || targetWindow.webContents.isLoadingMainFrame()) {
    queuePendingDeepLink(targetWindow.id, url);
    return;
  }

  targetWindow.webContents.send('add-extension', url);
}

function getResumeSessionId(parsedUrl: URL): string | null {
  try {
    const sessionId = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/, '')).trim();
    return sessionId || null;
  } catch {
    return null;
  }
}

async function createResumeChatWindow(parsedUrl: URL, dir?: string): Promise<boolean> {
  const resumeSessionId = getResumeSessionId(parsedUrl);
  if (!resumeSessionId) {
    log.warn('[Main] Ignoring crane://resume URL without a session id');
    return false;
  }

  await createChat(app, { dir, resumeSessionId });
  return true;
}

async function handleProtocolUrl(url: string, parsedUrl: URL) {
  if (!url) return;

  const recentDirs = loadRecentDirs();
  const openDir = recentDirs.length > 0 ? recentDirs[0] : null;

  if (parsedUrl.hostname === 'new-session') {
    const prompt = parsedUrl.searchParams.get('prompt') || undefined;
    await createChat(app, {
      dir: openDir || undefined,
      initialMessage: prompt,
      initialMessageNoAutoSubmit: prompt !== undefined,
    });
    return;
  } else if (parsedUrl.hostname === 'resume') {
    await createResumeChatWindow(parsedUrl, openDir || undefined);
    return;
  } else if (parsedUrl.hostname === 'bot' || parsedUrl.hostname === 'recipe') {
    const existingWindows = BrowserWindow.getAllWindows();
    const targetWindow =
      existingWindows.length > 0
        ? existingWindows[0]
        : await createChat(app, { dir: openDir || undefined });
    if (!targetWindow) return;
    await processProtocolUrl(url, parsedUrl, targetWindow);
  } else {
    const regularWindows = getRegularWindows();
    let targetWindow: BrowserWindow | undefined;
    if (regularWindows.length > 0) {
      targetWindow = regularWindows[0];
      if (targetWindow.isMinimized()) {
        targetWindow.restore();
      }
      targetWindow.focus();
    } else {
      targetWindow = await createChat(app, { dir: openDir || undefined });
    }

    if (!targetWindow) return;

    if (targetWindow.webContents.isLoadingMainFrame()) {
      queuePendingDeepLink(targetWindow.id, url);
    } else {
      await processProtocolUrl(url, parsedUrl, targetWindow);
    }
  }
}

async function processProtocolUrl(url: string, parsedUrl: URL, window: BrowserWindow) {
  const recentDirs = loadRecentDirs();
  const openDir = recentDirs.length > 0 ? recentDirs[0] : null;

  if (parsedUrl.hostname === 'extension') {
    window.webContents.send('add-extension', url);
  } else if (parsedUrl.hostname === 'bot' || parsedUrl.hostname === 'recipe') {
    const deeplinkData = parseRecipeDeeplink(url);
    const scheduledJobId = parsedUrl.searchParams.get('scheduledJob');

    await createChat(app, {
      dir: openDir || undefined,
      recipeDeeplink: deeplinkData?.config,
      scheduledJobId: scheduledJobId || undefined,
      recipeParameters: deeplinkData?.parameters,
    });
  }
}

let windowDeeplinkURL: string | null = null;

app.on('open-url', async (_event, url) => {
  if (process.platform !== 'win32') {
    const parsedUrl = new URL(url);

    log.info(
      '[Main] Received open-url event:',
      url.includes('key=') ? url.replace(/key=[^&]+/, 'key=REDACTED') : url
    );

    await app.whenReady();

    const recentDirs = loadRecentDirs();
    const openDir = recentDirs.length > 0 ? recentDirs[0] : null;

    // Handle new-session URL by creating a fresh chat window
    if (parsedUrl.hostname === 'new-session') {
      log.info('[Main] Detected new-session URL, creating new chat window');
      openUrlHandledLaunch = true;
      const prompt = parsedUrl.searchParams.get('prompt') || undefined;
      await createChat(app, {
        dir: openDir || undefined,
        initialMessage: prompt,
        initialMessageNoAutoSubmit: prompt !== undefined,
      });
      return;
    }

    if (parsedUrl.hostname === 'resume') {
      log.info('[Main] Detected resume URL, creating session resume window');
      openUrlHandledLaunch = await createResumeChatWindow(parsedUrl, openDir || undefined);
      return;
    }

    // Handle bot/recipe URLs by directly creating a new window
    if (parsedUrl.hostname === 'bot' || parsedUrl.hostname === 'recipe') {
      log.info('[Main] Detected bot/recipe URL, creating new chat window');
      openUrlHandledLaunch = true;
      const deeplinkData = parseRecipeDeeplink(url);
      if (deeplinkData) {
        windowDeeplinkURL = url;
      }
      const scheduledJobId = parsedUrl.searchParams.get('scheduledJob');

      await createChat(app, {
        dir: openDir || undefined,
        recipeDeeplink: deeplinkData?.config,
        scheduledJobId: scheduledJobId || undefined,
        recipeParameters: deeplinkData?.parameters,
      });
      windowDeeplinkURL = null;
      return;
    }

    // For extension URLs, send to an existing regular window or open one
    const regularWindows = getRegularWindows();
    if (regularWindows.length > 0) {
      const targetWindow = regularWindows[0];
      if (targetWindow.isMinimized()) targetWindow.restore();
      targetWindow.focus();
      if (parsedUrl.hostname === 'extension') {
        deliverExtensionDeepLink(url, targetWindow);
      }
    } else {
      openUrlHandledLaunch = true;
      const newWindow = await createChat(app, { dir: openDir || undefined });
      if (!newWindow) return;
      queuePendingDeepLink(newWindow.id, url);
    }
  }
});

// Handle macOS drag-and-drop onto dock icon
app.on('will-finish-launching', () => {
  if (process.platform === 'darwin') {
    app.setAboutPanelOptions({
      applicationName: 'Crane',
      applicationVersion: app.getVersion(),
    });
  }
});

// Handle drag-and-drop onto dock icon
app.on('open-file', async (event, filePath) => {
  event.preventDefault();
  await handleFileOpen(filePath);
});

// Handle multiple files/folders (macOS only)
if (process.platform === 'darwin') {
  // Use type assertion for non-standard Electron event
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.on('open-files' as any, async (event: any, filePaths: string[]) => {
    event.preventDefault();
    for (const filePath of filePaths) {
      await handleFileOpen(filePath);
    }
  });
}

async function handleFileOpen(filePath: string) {
  try {
    if (!filePath || typeof filePath !== 'string') {
      return;
    }

    const stats = fsSync.lstatSync(filePath);
    let targetDir = filePath;

    // If it's a file, use its parent directory
    if (stats.isFile()) {
      targetDir = path.dirname(filePath);
    }

    // Add to recent directories
    addRecentDir(targetDir);

    // Create new window for the directory
    const newWindow = await createChat(app, { dir: targetDir });

    // Focus the new window
    if (newWindow) {
      newWindow.show();
      newWindow.focus();
      newWindow.moveTop();
    }
  } catch (error) {
    console.error('Failed to handle file open:', error);

    // Show user-friendly error notification
    new Notification({
      title: 'Crane',
      body: dialogT().couldNotOpenDirectory(path.basename(filePath)),
    }).show();
  }
}

declare var MAIN_WINDOW_VITE_DEV_SERVER_URL: string;
declare var MAIN_WINDOW_VITE_NAME: string;

function getAppUrl(): URL {
  return MAIN_WINDOW_VITE_DEV_SERVER_URL
    ? new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL)
    : pathToFileURL(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
}

// The renderer holds the preload bridge (file access, module installs, …), so a
// top-level navigation to a remote page would hand that bridge to third-party
// content. Only the app's own document tree may navigate; everything else opens
// in the system browser through the same allow-list used for links.
function isAppDocumentUrl(targetUrl: string): boolean {
  try {
    const appUrl = getAppUrl();
    const target = new URL(targetUrl);
    if (appUrl.protocol === 'file:') {
      if (target.protocol !== 'file:') return false;
      const appDir = path.dirname(fileURLToPath(appUrl));
      const relative = path.relative(appDir, fileURLToPath(target));
      return (
        relative !== '..' &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative)
      );
    }
    return target.origin === appUrl.origin;
  } catch {
    return false;
  }
}

function hardenWindowNavigation(win: BrowserWindow): void {
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (isAppDocumentUrl(targetUrl)) return;
    event.preventDefault();
    void openExternalUrl(targetUrl, win, getConfiguredGooseLocale()).catch((error) => {
      log.error('Failed to open external URL:', error);
    });
  });
  win.webContents.on('will-redirect', (event, targetUrl) => {
    if (isAppDocumentUrl(targetUrl)) return;
    event.preventDefault();
  });
}

// Parse command line arguments
const parseArgs = () => {
  let dirPath = null;

  // Remove first two elements in dev mode (electron and script path)
  const args = !dirPath && app.isPackaged ? process.argv : process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dir' && i + 1 < args.length) {
      dirPath = args[i + 1];
      break;
    }
  }

  if (!dirPath && process.stdin.isTTY) {
    try {
      const cwd = process.cwd();
      if (path.parse(cwd).root !== cwd) {
        dirPath = cwd;
      }
    } catch {
      // cwd unavailable; fall through to recentDirs
    }
  }

  return { dirPath };
};

interface BundledConfig {
  defaultProvider?: string;
  defaultModel?: string;
  predefinedModels?: string;
  version?: string;
}

const getBundledConfig = (): BundledConfig => {
  //{env-macro-start}//
  //needed when goose is bundled for a specific provider
  //{env-macro-end}//
  return {
    defaultProvider: process.env.GOOSE_DEFAULT_PROVIDER,
    defaultModel: process.env.GOOSE_DEFAULT_MODEL,
    predefinedModels: process.env.GOOSE_PREDEFINED_MODELS,
    version: process.env.GOOSE_VERSION,
  };
};

const { defaultProvider, defaultModel, predefinedModels, version } = getBundledConfig();

const GENERATED_SECRET = crypto.randomBytes(32).toString('hex');

interface ExternalBackend {
  source: 'env' | 'settings';
  url: string;
  secret: string;
  certFingerprint?: string;
  workingDir?: string;
}

const getExternalBackendUrlFromEnv = (): string | null => {
  if (!process.env.GOOSE_EXTERNAL_BACKEND) {
    return null;
  }

  const configuredUrl = process.env.GOOSE_EXTERNAL_BACKEND_URL?.trim();
  if (configuredUrl) {
    return configuredUrl;
  }

  return `http://127.0.0.1:${process.env.GOOSE_PORT || '3000'}`;
};

const getExternalBackendFromEnv = (): ExternalBackend | null => {
  const url = getExternalBackendUrlFromEnv();
  if (!url) {
    return null;
  }

  const secret = process.env.GOOSE_SERVER__SECRET_KEY;
  if (!secret) {
    throw new Error(
      'GOOSE_SERVER__SECRET_KEY must be set when using GOOSE_EXTERNAL_BACKEND. ' +
        'Set it to the same value on both the server and the desktop client.'
    );
  }

  return {
    source: 'env',
    url,
    secret,
  };
};

const getServerSecret = (settings: Settings): string => {
  if (settings.externalGoosed?.enabled && settings.externalGoosed.secret) {
    return settings.externalGoosed.secret;
  }
  return GENERATED_SECRET;
};

const getActiveExternalBackend = (settings: Settings): ExternalBackend | null => {
  const envBackend = getExternalBackendFromEnv();
  if (envBackend) {
    return {
      ...envBackend,
      workingDir: settings.externalGoosed?.workingDir,
    };
  }

  if (settings.externalGoosed?.enabled && settings.externalGoosed.url) {
    return {
      source: 'settings',
      url: settings.externalGoosed.url,
      secret: getServerSecret(settings),
      certFingerprint: settings.externalGoosed.certFingerprint,
      workingDir: settings.externalGoosed.workingDir,
    };
  }

  return null;
};

const getExternalBackendForCsp = (settings: Settings) => {
  const envUrl = getExternalBackendUrlFromEnv();
  if (!envUrl) {
    return settings.externalGoosed;
  }

  return {
    ...settings.externalGoosed,
    enabled: true,
    url: envUrl,
  };
};

let appConfig = {
  GOOSE_DEFAULT_PROVIDER: defaultProvider,
  GOOSE_DEFAULT_MODEL: defaultModel,
  GOOSE_PREDEFINED_MODELS: predefinedModels,
  GOOSE_PATH_ROOT: sanitizeGoosePathRoot(process.env),
  GOOSE_WORKING_DIR: '',
  // Whether the window is bound to an external backend (fixed at window
  // creation via gooseServeLeases) and which URL it is bound to.
  GOOSE_EXTERNAL_BACKEND: false,
  GOOSE_EXTERNAL_BACKEND_URL: '',
  GOOSE_EXTERNAL_BACKEND_SOURCE: '',
  // Start with the env-var override; the OS region locale is filled in after app.ready
  // (see updateLocaleFromSystem below) since getSystemLocale() cannot be called earlier.
  GOOSE_LOCALE: process.env.GOOSE_LOCALE || undefined,
  // If GOOSE_ALLOWLIST_WARNING env var is not set, defaults to false (strict blocking mode)
  GOOSE_ALLOWLIST_WARNING: process.env.GOOSE_ALLOWLIST_WARNING === 'true',
};

const windowMap = new Map<number, BrowserWindow>();
const appWindows = new Map<string, BrowserWindow>();
const desktopFileAccess = new DesktopFileAccess();

// 渲染层文件操作的许可根：用户在原生对话框（保存 / 选择）里显式选过的
// 路径按窗口记录，允许 write-file / preview 等作用其上或其内。
const explicitlyGrantedPaths = new Map<number, Set<string>>();

function grantRendererPath(
  windowId: number | undefined,
  ...paths: Array<string | null | undefined>
): void {
  if (!windowId) return;
  let granted = explicitlyGrantedPaths.get(windowId);
  if (!granted) {
    granted = new Set<string>();
    explicitlyGrantedPaths.set(windowId, granted);
  }
  for (const candidate of paths) {
    if (typeof candidate === 'string' && candidate.length > 0) {
      granted.add(normalizePathKey(candidate));
    }
  }
}

function isGrantedRendererPath(windowId: number, target: string): boolean {
  const granted = explicitlyGrantedPaths.get(windowId);
  if (!granted) return false;
  const key = normalizePathKey(target);
  return [...granted].some(
    (grantedKey) => key === grantedKey || key.startsWith(grantedKey.endsWith(path.sep) ? grantedKey : grantedKey + path.sep)
  );
}

/** 渲染层只读操作（preview:read / list-files）的许可根。 */
function rendererReadRoots(windowId: number): string[] {
  return [
    app.getPath('userData'),
    os.homedir(),
    desktopFileAccess.getWorkingDirectory(windowId),
    sessionMemoryDirectories.get(windowId) ?? null,
    // 开发态额外允许仓库根目录：旧会话里的相对路径常指向当前仓库。
    app.isPackaged ? null : path.resolve(process.cwd(), '..', '..'),
  ].filter((root): root is string => Boolean(root));
}

/** 渲染层写操作（write-file / ensure-directory）的许可根，比读更窄。 */
function rendererWriteRoots(windowId: number): string[] {
  return [
    app.getPath('userData'),
    desktopFileAccess.getWorkingDirectory(windowId),
  ].filter((root): root is string => Boolean(root));
}

function requireRegularRendererWindow(event: IpcMainInvokeEvent): BrowserWindow {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  const senderFrame = event.senderFrame;
  if (
    !senderWindow ||
    !senderFrame ||
    !isAuthorizedFileAccessRequest(
      {
        isRegisteredWindow:
          windowMap.get(senderWindow.id) === senderWindow ||
          [...appWindows.values()].includes(senderWindow),
        isMainFrame: senderFrame === event.sender.mainFrame,
        rendererUrl: senderFrame.url,
      },
      getAppUrl()
    )
  ) {
    throw new Error('This renderer is not authorized for local file access');
  }
  return senderWindow;
}

function getRegularWindows(): BrowserWindow[] {
  return [...windowMap.values()].filter((w) => !w.isDestroyed());
}

const gooseServeLeases = new GooseServeLeaseRegistry(log);

const remoteHostRuntime = new RemoteHostRuntime({
  version: app.getVersion(),
  getSettings: () => getSettings(),
  updateSettings: (patch) => {
    updateSettings((settings) => {
      settings.remoteHost = { ...settings.remoteHost, ...patch };
    });
  },
  getAcpUrl: () => gooseServeLeases.getAnyAcpUrl(),
  defaultWorkspaceRoots: () => {
    const recent = loadRecentDirs();
    return recent.length > 0 ? [recent[0]] : [process.cwd()];
  },
  defaultDeviceName: () => os.hostname() || 'Crane Desktop',
  log: createRemoteHostLogger((level, message, fields) => {
    const line = `[remote-host] ${message}`;
    const payload = Object.keys(fields).length > 0 ? fields : '';
    if (level === 'debug') log.debug(line, payload);
    else if (level === 'info') log.info(line, payload);
    else if (level === 'warn') log.warn(line, payload);
    else log.error(line, payload);
  }),
});

remoteHostRuntime.subscribe((status) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('remote-host:status', status);
  }
});

// A workspace folder can be added from the phone; the settings page shows the
// same list, so the Host pushes the updated roots to every window.
remoteHostRuntime.subscribeWorkspaceRoots((roots) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('remote-host:workspace-roots', roots);
  }
});

ipcMain.handle('remote-host:status', () => remoteHostRuntime.getStatus());
ipcMain.handle('remote-host:workspace-roots', () => remoteHostRuntime.workspaceRoots());
ipcMain.handle('remote-host:account', () => remoteHostRuntime.accountOverview());
ipcMain.handle('account:status', () => remoteHostRuntime.accountStatus());
ipcMain.handle('account:model-catalog', () => remoteHostRuntime.accountModelCatalog());

// The account's model catalog becomes an OpenAI-compatible engine provider so
// signed-in chats use the cloud models instead of a locally configured route.
let previousAccountDefaults: { providerId: string; modelId: string | null } | null = null;
let activeAccountProviderId: string | null = null;

function broadcastAccountModelsUpdated(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('account:models-updated');
  }
}

async function syncAccountModelsToEngines(
  acpUrls: string[] = gooseServeLeases.liveAcpUrls()
): Promise<void> {
  if (acpUrls.length === 0) return;
  const config = await remoteHostRuntime.accountProviderConfig().catch(() => null);
  if (config === null) return;
  if (previousAccountDefaults === null) {
    const current = await readAcpDefaults(acpUrls[0]).catch(() => null);
    if (
      current !== null &&
      current.providerName !== ACCOUNT_PROVIDER_NAME &&
      (activeAccountProviderId === null || current.providerId !== activeAccountProviderId)
    ) {
      previousAccountDefaults = current;
    }
  }
  const results = await Promise.allSettled(
    acpUrls.map((acpUrl) =>
      syncAccountProvider(acpUrl, {
        baseUrl: config.baseUrl,
        token: config.token,
        models: config.models,
        modelContextLimits: config.modelContextLimits,
        modelVision: config.modelVision,
        customProvidersDir: customProvidersDir(),
        defaultModelId: config.defaultModelId,
        logger: log,
      })
    )
  );
  for (const result of results) {
    if (result.status === 'fulfilled' && result.value !== null) {
      activeAccountProviderId = result.value;
    } else if (result.status === 'rejected') {
      log.warn('[account-provider] sync failed', result.reason);
    }
  }
  broadcastAccountModelsUpdated();
}

async function clearAccountProviderFromEngines(): Promise<void> {
  const acpUrls = gooseServeLeases.liveAcpUrls();
  const previous = previousAccountDefaults;
  previousAccountDefaults = null;
  activeAccountProviderId = null;
  if (acpUrls.length === 0) return;
  const results = await Promise.allSettled(
    acpUrls.map((acpUrl) => removeAccountProvider(acpUrl, previous, log))
  );
  for (const result of results) {
    if (result.status === 'rejected') {
      log.warn('[account-provider] removal failed', result.reason);
    }
  }
  broadcastAccountModelsUpdated();
}

ipcMain.handle('account:login', async (_event, input: unknown) => {
  if (!isAccountLogin(input)) throw new Error('Invalid account login payload.');
  const status = await remoteHostRuntime.loginAccount(input);
  if (status.isLoggedIn) void syncAccountModelsToEngines();
  return status;
});
ipcMain.handle('account:logout', async () => {
  const status = await remoteHostRuntime.logoutAccount();
  await clearAccountProviderFromEngines();
  return status;
});

remoteHostRuntime.subscribeAccount((status) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('account:status', status);
  }
});

function isAccountLogin(value: unknown): value is {
  email: string;
  password: string;
  mode?: 'login' | 'register';
} {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const mode = input.mode;
  return (
    typeof input.email === 'string' &&
    typeof input.password === 'string' &&
    (mode === undefined || mode === 'login' || mode === 'register')
  );
}
ipcMain.handle('remote-host:configure', (_event, patch: unknown) =>
  remoteHostRuntime.configure(isRemoteHostPatch(patch) ? patch : {})
);
ipcMain.handle('remote-host:login', (_event, input: unknown) => {
  if (!isRemoteHostLogin(input)) {
    throw new Error('Invalid Remote Host login payload.');
  }
  return remoteHostRuntime.login(input);
});
ipcMain.handle('remote-host:revoke', () => remoteHostRuntime.revoke());
ipcMain.handle('remote-host:restart', () => remoteHostRuntime.restart());

function isRemoteHostSettings(value: unknown): value is {
  enabled: boolean;
  baseUrl: string;
  deviceName: string;
  workspaceRoots: string[];
} {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const settings = value as Record<string, unknown>;
  return (
    typeof settings.enabled === 'boolean' &&
    typeof settings.baseUrl === 'string' &&
    typeof settings.deviceName === 'string' &&
    Array.isArray(settings.workspaceRoots) &&
    settings.workspaceRoots.every((item) => typeof item === 'string')
  );
}

function isRemoteHostLogin(value: unknown): value is {
  baseUrl: string;
  email: string;
  password: string;
  deviceName: string;
  workspaceRoots: string[];
} {  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  return (
    typeof input.baseUrl === 'string' &&
    typeof input.email === 'string' &&
    typeof input.password === 'string' &&
    typeof input.deviceName === 'string' &&
    Array.isArray(input.workspaceRoots) &&
    input.workspaceRoots.every((item) => typeof item === 'string')
  );
}

function isRemoteHostPatch(value: unknown): value is {
  enabled?: boolean;
  baseUrl?: string;
  deviceName?: string;
  workspaceRoots?: string[];
} {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const patch = value as Record<string, unknown>;
  return (
    (patch.enabled === undefined || typeof patch.enabled === 'boolean') &&
    (patch.baseUrl === undefined || typeof patch.baseUrl === 'string') &&
    (patch.deviceName === undefined || typeof patch.deviceName === 'string') &&
    (patch.workspaceRoots === undefined ||
      (Array.isArray(patch.workspaceRoots) &&
        patch.workspaceRoots.every((item) => typeof item === 'string')))
  );
}

/**
 * Minimal diagnostics dialog. It deliberately shows no tokens, keys or
 * workspace paths; configuration stays in settings.json/env for P0.
 */
async function showRemoteHostStatusDialog(): Promise<void> {
  const status = remoteHostRuntime.getStatus();
  const lines = [
    `State: ${status.state}`,
    `Backend: ${status.backend}`,
    status.device
      ? `Device: ${status.device.name} (${status.device.deviceId})`
      : 'Device: not registered',
    status.device?.account ? `Account: ${status.device.account}` : undefined,
    `Peers: ${status.peers.length}${
      status.peers.length > 0 ? ` (${status.peers.map((peer) => peer.transport).join(', ')})` : ''
    }`,
    status.lastErrorCode ? `Last error: ${status.lastErrorCode}` : undefined,
  ].filter((line): line is string => line !== undefined);
  await dialog.showMessageBox({
    type: 'info',
    title: menuT('Remote Host Status'),
    message: menuT('Remote Host Status'),
    detail: lines.join('\n'),
    buttons: ['OK'],
  });
}

const windowPowerSaveBlockers = new Map<number, number>(); // windowId -> blockerId
// Track pending initial messages per window
const pendingInitialMessages = new Map<number, string>(); // windowId -> initialMessage
const pendingInitialMessageNoAutoSubmit = new Set<number>(); // windowIds whose initialMessage should NOT auto-submit

interface CreateChatOptions {
  initialMessage?: string;
  initialMessageNoAutoSubmit?: boolean;
  dir?: string;
  resumeSessionId?: string;
  viewType?: string;
  recipeDeeplink?: string;
  recipeId?: string;
  scheduledJobId?: string;
  recipeParameters?: Record<string, string>;
}

const createChat = async (
  app: App,
  options: CreateChatOptions = {}
): Promise<BrowserWindow | undefined> => {
  const {
    initialMessage,
    initialMessageNoAutoSubmit,
    dir,
    resumeSessionId,
    viewType,
    recipeDeeplink,
    recipeId,
    scheduledJobId,
    recipeParameters,
  } = options;
  const strings = dialogT();
  const settings = getSettings();

  let externalBackend: ExternalBackend | null;
  try {
    externalBackend = getActiveExternalBackend(settings);
  } catch (error) {
    dialog.showMessageBoxSync({
      type: 'error',
      title: strings.externalBackendMisconfiguredTitle,
      message: strings.externalBackendInvalidEnvironment,
      detail: errorMessage(error),
      buttons: [strings.quit],
    });
    app.quit();
    return;
  }

  if (externalBackend?.certFingerprint) {
    const url = externalBackend.url;
    const usesHttps = (() => {
      try {
        return new URL(url).protocol === 'https:';
      } catch {
        return false;
      }
    })();

    if (!usesHttps) {
      const response = dialog.showMessageBoxSync({
        type: 'error',
        title: strings.externalBackendMisconfiguredTitle,
        message: strings.externalBackendFingerprintRequiresHttps,
        detail: strings.externalBackendFingerprintHttpsDetail,
        buttons: [strings.disableExternalBackendAndRetry, strings.quit],
        defaultId: 0,
        cancelId: 1,
      });

      if (response === 0) {
        updateSettings((s) => {
          if (s.externalGoosed) {
            s.externalGoosed.enabled = false;
          }
        });
        return createChat(app, options);
      }

      app.quit();
      return;
    }
  }

  const serverSecret = externalBackend ? externalBackend.secret : GENERATED_SECRET;
  let workingDir = resolveWorkingDir(externalBackend?.workingDir, dir, os.homedir());
  let gooseServeLease: GooseServeLease | null = null;

  if (externalBackend) {
    let externalCertificateTrust: BackendCertificateTrustRegistration | null = null;

    try {
      const externalBaseUrl = normalizeAcpHttpBaseUrl(externalBackend.url);
      const externalBase = new URL(externalBaseUrl);
      if (externalBase.protocol === 'https:') {
        externalCertificateTrust = trustBackendCertificate(
          externalBase.hostname,
          externalBackend.certFingerprint ?? null
        );
      }

      const externalBackendCheck = await connectRemoteBackend({
        baseUrl: externalBaseUrl,
        serverSecret,
        pinnedHostname: externalBackend.certFingerprint ? externalBase.hostname : null,
      });
      if (!externalBackendCheck.ok) {
        externalCertificateTrust?.release();
        log.error(`External backend check failed: ${externalBackendCheck.failure}`);
        const canDisableExternalBackend = externalBackend.source === 'settings';
        const response = dialog.showMessageBoxSync({
          type: 'error',
          title: strings.externalBackendUnreachableTitle,
          message: strings.externalBackendUnreachableMessage(externalBaseUrl),
          detail: externalBackendCheck.failure ?? undefined,
          buttons: canDisableExternalBackend
            ? [strings.disableExternalBackendAndRetry, strings.quit]
            : [strings.quit],
          defaultId: 0,
          cancelId: canDisableExternalBackend ? 1 : 0,
        });

        if (canDisableExternalBackend && response === 0) {
          updateSettings((s) => {
            if (s.externalGoosed) {
              s.externalGoosed.enabled = false;
            }
          });
          return createChat(app, options);
        }

        app.quit();
        return;
      }

      const resolvedAcpUrl = externalBackendCheck.acpUrl;
      if (!resolvedAcpUrl) {
        throw new Error('External backend check did not resolve an ACP endpoint');
      }

      const originLease = leaseBackendOrigin(resolvedAcpUrl);
      const leaseCertificateTrust = externalCertificateTrust;
      externalCertificateTrust = null;
      gooseServeLease = gooseServeLeases.createExternal(resolvedAcpUrl, serverSecret, async () => {
        originLease.release();
        leaseCertificateTrust?.release();
      });
    } catch (error) {
      externalCertificateTrust?.release();
      log.error('External ACP backend is misconfigured', error);
      const canDisableExternalBackend = externalBackend.source === 'settings';
      const response = dialog.showMessageBoxSync({
        type: 'error',
        title: strings.externalBackendMisconfiguredTitle,
        message: strings.externalBackendInvalidUrl,
        detail: errorMessage(error),
        buttons: canDisableExternalBackend
          ? [strings.disableExternalBackendAndRetry, strings.quit]
          : [strings.quit],
        defaultId: 0,
        cancelId: canDisableExternalBackend ? 1 : 0,
      });

      if (canDisableExternalBackend && response === 0) {
        updateSettings((s) => {
          if (s.externalGoosed) {
            s.externalGoosed.enabled = false;
          }
        });
        return createChat(app, options);
      }

      app.quit();
      return;
    }
  } else {
    const localCertificateTrust = trustBackendCertificate('127.0.0.1', null);

    const loginShellPath = await getLoginShellPath(log);

    let gooseServeResult: Awaited<ReturnType<typeof startGooseServe>>;
    try {
      gooseServeResult = await startGooseServe({
        serverSecret,
        dir: workingDir,
        tls: true,
        env: {
          GOOSE_PATH_ROOT: appConfig.GOOSE_PATH_ROOT as string | undefined,
        },
        loginShellPath,
        isPackaged: app.isPackaged,
        resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
        logger: log,
        diagnosticsDir: STARTUP_LOGS_DIR,
        readinessFetch: net.fetch as unknown as typeof globalThis.fetch,
      });
      if (!gooseServeResult.certFingerprint) {
        await gooseServeResult.cleanup();
        throw new Error(
          'Crane engine started with TLS but did not return a certificate fingerprint'
        );
      }

      const localCertFingerprint = normalizeFingerprint(gooseServeResult.certFingerprint);
      if (
        localCertificateTrust.trust.fingerprint &&
        localCertificateTrust.trust.fingerprint !== localCertFingerprint
      ) {
        await gooseServeResult.cleanup();
        throw new Error('Crane engine TLS certificate fingerprint did not match readiness probe');
      }
      localCertificateTrust.trust.fingerprint = localCertFingerprint;
    } catch (error) {
      localCertificateTrust.release();
      log.error('goose serve failed to start', error);
      dialog.showMessageBoxSync({
        type: 'error',
        title: strings.craneFailedToStartTitle,
        message: strings.backendFailedToStart,
        detail: [
          `${strings.backendDetailLabel}: ${strings.backendName}`,
          `${strings.readinessCheckDetailLabel}: HTTPS GET /status`,
          `${strings.startupErrorDetailLabel}:\n${errorMessage(error)}`,
        ].join('\n\n'),
        buttons: [strings.ok],
      });
      app.quit();
      return;
    }

    workingDir = gooseServeResult.workingDir;
    const cleanupGooseServe = gooseServeResult.cleanup;
    gooseServeResult.cleanup = async () => {
      try {
        await cleanupGooseServe();
      } finally {
        localCertificateTrust.release();
      }
    };
    gooseServeLease = gooseServeLeases.create(gooseServeResult, serverSecret);
  }

  const cleanupUnregisteredGooseServeLease = async () => {
    if (!gooseServeLease) {
      return;
    }

    const lease = gooseServeLease;
    gooseServeLease = null;
    await gooseServeLeases.cleanupLease(lease);
  };

  let mainWindowState: ReturnType<typeof windowStateKeeper>;
  let mainWindow: BrowserWindow;
  try {
    mainWindowState = windowStateKeeper({
      defaultWidth: 1280,
      // 默认高度从 800 提高到 960：1280×800 偏扁，主界面（标题栏 + 会话区 +
      // 输入框）在默认窗口下纵向空间局促；宽度保持不变。
      defaultHeight: 960,
    });

    mainWindow = new BrowserWindow({
      show: false,
      titleBarStyle: process.platform === 'darwin' ? 'hidden' : 'default',
      trafficLightPosition: process.platform === 'darwin' ? { x: 20, y: 16 } : undefined,
      vibrancy: process.platform === 'darwin' ? 'window' : undefined,
      // 全平台无原生标题栏：Windows/Linux 用自绘 TitleBar（拖拽区 + 窗口控制
      // IPC），mac 用 hidden titlebar + 交通灯。无框窗口在 Windows 上保留
      // WS_THICKFRAME，缩放边缘 / Aero Snap / 拖拽区双击最大化照常工作。
      frame: false,
      // windowStateKeeper persists the outer window bounds (getBounds), so the
      // window must be restored by outer bounds too. With useContentSize the saved
      // outer height is reapplied as the content height, growing the window by the
      // frame height on every launch on framed platforms (#9363).
      x: mainWindowState.x,
      y: mainWindowState.y,
      width: mainWindowState.width,
      height: mainWindowState.height,
      minWidth: 480,
      minHeight: 400,
      resizable: true,
      icon: windowIconPath,
      webPreferences: {
        spellcheck: settings.spellcheckEnabled ?? true,
        preload: path.join(__dirname, 'preload.js'),
        webSecurity: true,
        nodeIntegration: false,
        contextIsolation: true,
        additionalArguments: [
          JSON.stringify({
            ...appConfig,
            GOOSE_LOCALE: getConfiguredGooseLocale(),
            GOOSE_WORKING_DIR: workingDir,
            GOOSE_EXTERNAL_BACKEND: externalBackend !== null,
            GOOSE_EXTERNAL_BACKEND_URL: externalBackend?.url ?? '',
            GOOSE_EXTERNAL_BACKEND_SOURCE: externalBackend?.source ?? '',
            REQUEST_DIR: dir,
            GOOSE_VERSION: version,
            recipeDeeplink: recipeDeeplink,
            recipeId: recipeId,
            recipeParameters: recipeParameters,
            scheduledJobId: scheduledJobId,
            SECURITY_ML_MODEL_MAPPING: process.env.SECURITY_ML_MODEL_MAPPING,
            SECURITY_PROMPT_ENABLED_OVERRIDE: process.env.SECURITY_PROMPT_ENABLED_OVERRIDE,
            SECURITY_COMMAND_CLASSIFIER_ENABLED_OVERRIDE:
              process.env.SECURITY_COMMAND_CLASSIFIER_ENABLED_OVERRIDE,
          }),
        ],
        partition: 'persist:goose',
      },
    });
  } catch (error) {
    await cleanupUnregisteredGooseServeLease();
    throw error;
  }

  if (gooseServeLease) {
    const lease = gooseServeLease;
    mainWindow.once('closed', () => {
      void gooseServeLeases.releaseWindow(mainWindow.id);
    });
    gooseServeLeases.attachWindow(mainWindow.id, lease);
    void syncAccountModelsToEngines([lease.acpUrl]);
    gooseServeLease = null;
  }

  // The Remote Host needs a live loopback engine; start it once the first
  // window has a lease. Repeated calls are no-ops while it is running.
  void remoteHostRuntime.reconcile();

  if (!app.isPackaged) {
    installExtension(REACT_DEVELOPER_TOOLS, {
      loadExtensionOptions: { allowFileAccess: true },
      session: mainWindow.webContents.session,
    })
      .then(() => log.info('added react dev tools'))
      .catch((err) => log.info('failed to install react dev tools:', err));
  }

  // Let windowStateKeeper manage the window
  mainWindowState.manage(mainWindow);

  mainWindow.webContents.session.setSpellCheckerLanguages(['en-US', 'en-GB']);
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const menu = new Menu();
    const hasSpellingSuggestions = params.dictionarySuggestions.length > 0 || params.misspelledWord;

    if (hasSpellingSuggestions) {
      for (const suggestion of params.dictionarySuggestions) {
        menu.append(
          new MenuItem({
            label: suggestion,
            click: () => mainWindow.webContents.replaceMisspelling(suggestion),
          })
        );
      }

      if (params.misspelledWord) {
        menu.append(
          new MenuItem({
            label: menuT('Add to dictionary'),
            click: () =>
              mainWindow.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
          })
        );
      }

      if (params.selectionText) {
        menu.append(new MenuItem({ type: 'separator' }));
      }
    }
    if (params.selectionText) {
      menu.append(
        new MenuItem({
          label: menuT('Cut'),
          accelerator: 'CmdOrCtrl+X',
          role: 'cut',
        })
      );
      menu.append(
        new MenuItem({
          label: menuT('Copy'),
          accelerator: 'CmdOrCtrl+C',
          role: 'copy',
        })
      );
    }

    // Only show paste in editable fields (text inputs)
    if (params.isEditable) {
      menu.append(
        new MenuItem({
          label: menuT('Paste'),
          accelerator: 'CmdOrCtrl+V',
          role: 'paste',
        })
      );
    }

    if (menu.items.length > 0) {
      menu.popup();
    }
  });

  // Handle new window creation for links (fallback for any links not handled by onClick)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalUrl(url, mainWindow, getConfiguredGooseLocale()).catch((error) => {
      log.error('Failed to open external URL:', error);
    });
    return { action: 'deny' };
  });
  hardenWindowNavigation(mainWindow);

  // Handle new-window events (alternative approach for external links)
  // Use type assertion for non-standard Electron event
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mainWindow.webContents.on('new-window' as any, function (event: any, url: string) {
    event.preventDefault();
    void openExternalUrl(url, mainWindow, getConfiguredGooseLocale()).catch((error) => {
      log.error('Failed to open external URL:', error);
    });
  });

  const windowId = mainWindow.id;
  const url = getAppUrl();

  let appPath = '/';
  const routeMap: Record<string, string> = {
    chat: '/',
    pair: '/pair',
    settings: '/settings',
    sessions: '/sessions',
    schedules: '/schedules',
    recipes: '/recipes',
    skills: '/skills',
    permission: '/permission',
    ConfigureProviders: '/configure-providers',
  };

  if (viewType) {
    appPath = routeMap[viewType] || '/';
  }
  if (
    appPath === '/' &&
    (recipeDeeplink !== undefined || recipeId !== undefined || initialMessage)
  ) {
    appPath = '/pair';
  }

  let searchParams = new URLSearchParams();
  if (resumeSessionId) {
    searchParams.set('resumeSessionId', resumeSessionId);
    if (appPath === '/') {
      appPath = '/pair';
    }
  }

  // Goose's react app uses HashRouter, so the path + search params follow a #/
  url.hash = `${appPath}?${searchParams.toString()}`;
  let formattedUrl = formatUrl(url);
  log.info('Opening URL: ', formattedUrl);
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  await desktopFileAccess.bindWindow(windowId, workingDir);
  if (mainWindow.isDestroyed()) {
    desktopFileAccess.unbindWindow(windowId);
    return;
  }
  windowMap.set(windowId, mainWindow);

  // Handle window closure
  mainWindow.on('closed', () => {
    windowMap.delete(windowId);
    desktopFileAccess.unbindWindow(windowId);
    explicitlyGrantedPaths.delete(windowId);
    sessionMemoryDirectories.delete(windowId);

    pendingInitialMessages.delete(windowId);
    pendingDeepLinks.delete(windowId);
    reactReadyWindows.delete(windowId);

    if (windowPowerSaveBlockers.has(windowId)) {
      const blockerId = windowPowerSaveBlockers.get(windowId)!;
      try {
        powerSaveBlocker.stop(blockerId);
        console.log(
          `[Main] Stopped power save blocker ${blockerId} for closing window ${windowId}`
        );
      } catch (error) {
        console.error(
          `[Main] Failed to stop power save blocker ${blockerId} for window ${windowId}:`,
          error
        );
      }
      windowPowerSaveBlockers.delete(windowId);
    }
  });

  mainWindow.loadURL(formattedUrl);

  // If we have an initial message, store it to send after React is ready
  if (initialMessage) {
    pendingInitialMessages.set(mainWindow.id, initialMessage);
    if (initialMessageNoAutoSubmit) {
      pendingInitialMessageNoAutoSubmit.add(mainWindow.id);
    }
  }

  // Set up local keyboard shortcuts that only work when the window is focused.
  // Dev-only: 生产包禁用 reload / devtools 快捷键，避免用户误触发。
  if (!app.isPackaged) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.key === 'r' && input.meta) {
        mainWindow.reload();
        event.preventDefault();
      }

      if (input.key === 'i' && input.alt && input.meta) {
        mainWindow.webContents.openDevTools();
        event.preventDefault();
      }
    });
  }

  mainWindow.on('app-command', (e, cmd) => {
    if (cmd === 'browser-backward') {
      mainWindow.webContents.send('mouse-back-button-clicked');
      e.preventDefault();
    }
  });

  const broadcastFullScreenState = () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('fullscreen-change', mainWindow.isFullScreen());
    }
  };
  mainWindow.on('enter-full-screen', broadcastFullScreenState);
  mainWindow.on('leave-full-screen', broadcastFullScreenState);

  // Handle mouse back button (button 3)
  // Use type assertion for non-standard Electron event
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mainWindow.webContents.on('mouse-up' as any, function (_event: any, mouseButton: number) {
    // MouseButton 3 is the back button.
    if (mouseButton === 3) {
      mainWindow.webContents.send('mouse-back-button-clicked');
    }
  });

  return mainWindow;
};

let activeLauncherWindow: BrowserWindow | null = null;

const createLauncher = () => {
  if (activeLauncherWindow && !activeLauncherWindow.isDestroyed()) {
    activeLauncherWindow.focus();
    return activeLauncherWindow;
  }

  const launcherWindow = new BrowserWindow({
    width: 600,
    height: 80,
    frame: false,
    transparent: process.platform === 'darwin',
    backgroundColor: process.platform === 'darwin' ? '#00000000' : '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      additionalArguments: [
        JSON.stringify({
          ...appConfig,
          GOOSE_LOCALE: getConfiguredGooseLocale(),
        }),
      ],
      partition: 'persist:goose',
    },
    skipTaskbar: true,
    alwaysOnTop: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: true,
    vibrancy: process.platform === 'darwin' ? 'window' : undefined,
  });

  // Center on screen
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.workAreaSize;
  const windowBounds = launcherWindow.getBounds();

  launcherWindow.setPosition(
    Math.round(width / 2 - windowBounds.width / 2),
    Math.round(height / 3 - windowBounds.height / 2)
  );

  // Load launcher window content
  const url = getAppUrl();

  url.hash = '/launcher';
  launcherWindow.loadURL(formatUrl(url));
  hardenWindowNavigation(launcherWindow);
  activeLauncherWindow = launcherWindow;

  launcherWindow.on('closed', () => {
    reactReadyWindows.delete(launcherWindow.id);
    activeLauncherWindow = null;
  });

  // Destroy window when it loses focus
  launcherWindow.on('blur', () => {
    launcherWindow.destroy();
  });

  // Also destroy on escape key
  launcherWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'Escape') {
      launcherWindow.destroy();
      event.preventDefault();
    }
  });

  return launcherWindow;
};

// Track tray instance
let tray: Tray | null = null;

const destroyTray = () => {
  if (tray) {
    tray.destroy();
    tray = null;
  }
};

const disableTray = () => {
  updateSettings((s) => {
    s.showMenuBarIcon = false;
  });
};

const createTray = () => {
  destroyTray();

  const trayIconName = getTrayIconFilename(process.platform);
  // 先找各平台图标，再兜底找模板图标（保证老资源布局也能起托盘）。
  const iconPath =
    resolveIconPath(trayIconName, iconDirs()) ?? resolveIconPath('iconTemplate.png', iconDirs());

  if (!iconPath) {
    console.warn('[Main] Tray icon not found. App will continue without system tray.');
    disableTray();
    return;
  }

  try {
    tray = new Tray(iconPath);
    setTrayRef(tray);
    updateTrayMenu(getUpdateAvailable());

    if (process.platform === 'win32') {
      tray.on('click', showWindow);
    }
  } catch (error) {
    console.error('[Main] Tray creation failed. App will continue without system tray.', error);
    disableTray();
    tray = null;
  }
};

const showWindow = async () => {
  const windows = BrowserWindow.getAllWindows().filter((win) => !isScreenshotWindow(win));

  if (windows.length === 0) {
    log.info('No windows are open, creating a new one...');
    const recentDirs = loadRecentDirs();
    const openDir = recentDirs.length > 0 ? recentDirs[0] : null;
    await createChat(app, { dir: openDir || undefined });
    return;
  }

  const initialOffsetX = 30;
  const initialOffsetY = 30;

  // Iterate over all windows
  windows.forEach((win, index) => {
    const currentBounds = win.getBounds();
    const newX = currentBounds.x + initialOffsetX * index;
    const newY = currentBounds.y + initialOffsetY * index;

    win.setBounds({
      x: newX,
      y: newY,
      width: currentBounds.width,
      height: currentBounds.height,
    });

    if (!win.isVisible()) {
      win.show();
    }

    win.focus();
  });
};

const buildRecentFilesMenu = () => {
  const recentDirs = loadRecentDirs();
  return recentDirs.map((dir) => ({
    label: dir,
    click: async () => {
      await createChat(app, { dir });
    },
  }));
};

const openDirectoryDialog = async (): Promise<OpenDialogReturnValue> => {
  // Get the current working directory from the focused window
  let defaultPath: string | undefined;
  const currentWindow = BrowserWindow.getFocusedWindow();

  if (currentWindow) {
    try {
      const currentWorkingDir = await currentWindow.webContents.executeJavaScript(
        `window.appConfig ? window.appConfig.get('GOOSE_WORKING_DIR') : null`
      );

      if (currentWorkingDir && typeof currentWorkingDir === 'string') {
        // Verify the directory exists before using it as default
        try {
          const stats = fsSync.lstatSync(currentWorkingDir);
          if (stats.isDirectory()) {
            defaultPath = currentWorkingDir;
          }
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error) {
            const fsError = error as { code?: string; message?: string };
            if (
              fsError.code === 'ENOENT' ||
              fsError.code === 'EACCES' ||
              fsError.code === 'EPERM'
            ) {
              console.warn(
                `Current working directory not accessible (${fsError.code}): ${currentWorkingDir}, falling back to home directory`
              );
              defaultPath = os.homedir();
            } else {
              console.warn(
                `Unexpected filesystem error (${fsError.code}) for directory ${currentWorkingDir}:`,
                fsError.message
              );
              defaultPath = os.homedir();
            }
          } else {
            console.warn(`Unexpected error checking directory ${currentWorkingDir}:`, error);
            defaultPath = os.homedir();
          }
        }
      }
    } catch (error) {
      console.warn('Failed to get current working directory from window:', error);
    }
  }

  if (!defaultPath) {
    defaultPath = os.homedir();
  }

  const result = (await dialog.showOpenDialog({
    properties: ['openFile', 'openDirectory', 'createDirectory'],
    defaultPath: defaultPath,
  })) as unknown as OpenDialogReturnValue;

  if (!result.canceled && result.filePaths.length > 0) {
    const selectedPath = result.filePaths[0];

    // If a file was selected, use its parent directory
    let dirToAdd = selectedPath;
    try {
      const stats = fsSync.lstatSync(selectedPath);

      // Reject symlinks for security
      if (stats.isSymbolicLink()) {
        console.warn(`Selected path is a symlink, using parent directory for security`);
        dirToAdd = path.dirname(selectedPath);
      } else if (stats.isFile()) {
        dirToAdd = path.dirname(selectedPath);
      }
    } catch {
      console.warn(`Could not stat selected path, using parent directory`);
      dirToAdd = path.dirname(selectedPath); // Fallback to parent directory
    }

    addRecentDir(dirToAdd);

    let deeplinkData: RecipeDeeplinkData | undefined = undefined;
    if (windowDeeplinkURL) {
      deeplinkData = parseRecipeDeeplink(windowDeeplinkURL);
    }
    await createChat(app, {
      dir: dirToAdd,
      recipeDeeplink: deeplinkData?.config,
      recipeParameters: deeplinkData?.parameters,
    });
  }
  return result;
};

interface RecipeDeeplinkData {
  config: string;
  parameters?: Record<string, string>;
}

function parseRecipeDeeplink(url: string): RecipeDeeplinkData | undefined {
  const parsedUrl = new URL(url);
  let recipeDeeplink = parsedUrl.searchParams.get('config');
  if (recipeDeeplink && !url.includes(recipeDeeplink)) {
    // URLSearchParams decodes + as space, which can break encoded configs
    // Parse raw query to preserve "+" characters in values like config
    const search = parsedUrl.search || '';
    const configMatch = search.match(/(?:[?&])config=([^&]*)/);
    let recipeDeeplinkTmp = configMatch ? configMatch[1] : null;
    if (recipeDeeplinkTmp) {
      try {
        recipeDeeplink = decodeURIComponent(recipeDeeplinkTmp);
      } catch (error) {
        console.error('[Main] parseRecipeDeeplink - Failed to decode:', errorMessage(error));
        return undefined;
      }
    }
  }
  if (!recipeDeeplink) {
    return undefined;
  }

  // Extract all query parameters except 'config' and 'scheduledJob' as recipe parameters
  // Use raw query string parsing to preserve '+' characters (consistent with config handling)
  const parameters: Record<string, string> = {};
  const search = parsedUrl.search || '';
  const paramMatches = search.matchAll(/[?&]([^=&]+)=([^&]*)/g);

  for (const match of paramMatches) {
    const key = match[1];
    const rawValue = match[2];

    if (key !== 'config' && key !== 'scheduledJob') {
      try {
        parameters[key] = decodeURIComponent(rawValue);
      } catch {
        // If decoding fails, use raw value
        parameters[key] = rawValue;
      }
    }
  }

  return {
    config: recipeDeeplink,
    parameters: Object.keys(parameters).length > 0 ? parameters : undefined,
  };
}

// Global error handler
const handleFatalError = (error: Error) => {
  const windows = BrowserWindow.getAllWindows();
  windows.forEach((win) => {
    win.webContents.send('fatal-error', error.message || 'An unexpected error occurred');
  });
};

process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', formatErrorForLogging(error));
  handleFatalError(error);
});

process.on('unhandledRejection', (error) => {
  console.error('Unhandled Rejection:', formatErrorForLogging(error));
  handleFatalError(error instanceof Error ? error : new Error(String(error)));
});

ipcMain.on('react-ready', (event) => {
  log.info('React ready event received');

  // Get the window that sent the react-ready event
  const window = BrowserWindow.fromWebContents(event.sender);
  const windowId = window?.id;

  if (windowId !== undefined) {
    reactReadyWindows.add(windowId);
  }

  // Send any pending initial message for this window
  if (windowId && pendingInitialMessages.has(windowId)) {
    const initialMessage = pendingInitialMessages.get(windowId)!;
    const noAutoSubmit = pendingInitialMessageNoAutoSubmit.has(windowId);
    log.info('Sending pending initial message to window:', initialMessage);
    window.webContents.send('set-initial-message', initialMessage, { noAutoSubmit });
    pendingInitialMessages.delete(windowId);
    pendingInitialMessageNoAutoSubmit.delete(windowId);
  }

  if (windowId && pendingDeepLinks.has(windowId) && window) {
    const deepLinkUrl = pendingDeepLinks.get(windowId)!;
    pendingDeepLinks.delete(windowId);
    log.info('Processing pending deep link for window:', windowId);
    try {
      const parsedUrl = new URL(deepLinkUrl);
      if (parsedUrl.hostname === 'extension') {
        window.webContents.send('add-extension', deepLinkUrl);
      }
    } catch (error) {
      log.error('Error processing pending deep link:', error);
    }
  }
});

// ---- Skills 启用/关闭：重命名 SKILL.md ↔ SKILL.md.disabled（可逆，不改内容） ----
const DISABLED_SKILLS_FILE = path.join(app.getPath('userData'), 'disabled-skills.json');

interface DisabledSkillRecord {
  name: string;
  description: string;
  global: boolean;
  dir: string;
}

function readDisabledSkills(): DisabledSkillRecord[] {
  try {
    if (!fsSync.existsSync(DISABLED_SKILLS_FILE)) return [];
    const data = JSON.parse(fsSync.readFileSync(DISABLED_SKILLS_FILE, 'utf8'));
    return Array.isArray(data)
      ? data.filter((record) => record && typeof record.dir === 'string')
      : [];
  } catch {
    return [];
  }
}

function writeDisabledSkills(records: DisabledSkillRecord[]) {
  atomicWriteFileSync(DISABLED_SKILLS_FILE, JSON.stringify(records, null, 2));
}

ipcMain.handle('skills:list-disabled', () =>
  readDisabledSkills().filter((record) =>
    fsSync.existsSync(path.join(record.dir, 'SKILL.md.disabled'))
  )
);

ipcMain.handle(
  'skills:set-enabled',
  (
    _event,
    skillPath: string,
    enabled: boolean,
    meta?: { name?: string; description?: string; global?: boolean }
  ) => {
    const base = path.basename(skillPath);
    if (base !== 'SKILL.md' && base !== 'SKILL.md.disabled') {
      throw new Error(`Not a skill manifest: ${skillPath}`);
    }
    const dir = path.dirname(skillPath);
    if (!path.isAbsolute(dir)) throw new Error(`Skill path must be absolute: ${skillPath}`);

    const active = path.join(dir, 'SKILL.md');
    const disabled = path.join(dir, 'SKILL.md.disabled');
    const records = readDisabledSkills().filter((record) => record.dir !== dir);

    if (enabled) {
      if (fsSync.existsSync(disabled)) fsSync.renameSync(disabled, active);
    } else {
      if (fsSync.existsSync(active)) fsSync.renameSync(active, disabled);
      records.push({
        name: meta?.name ?? path.basename(dir),
        description: meta?.description ?? '',
        global: Boolean(meta?.global),
        dir,
      });
    }
    writeDisabledSkills(records);
    return { ok: true };
  }
);

// 市场索引与安装包正文都走主进程：Chromium 栈（net.fetch，吃系统代理）优先，
// Node fetch（直连）兜底，两条通道都受 marketplaceFetch 里的域名白名单约束。
const marketplaceFetchers: NamedFetcher[] = [
  {
    name: 'net',
    fetch: async (input, signal) => {
      const response = await net.fetch(input, { signal });
      return { status: response.status, text: await response.text() };
    },
  },
  {
    name: 'node',
    fetch: async (input, signal) => {
      const response = await globalThis.fetch(input, {
        signal,
        headers: { 'user-agent': 'Crane-Marketplace' },
      });
      return { status: response.status, text: await response.text() };
    },
  },
];

// 安装比索引多一步：文件放大了，单文件超时放宽到 20s。
async function fetchMarketplacePackageFile(url: string): Promise<string> {
  const result = await fetchMarketplaceText(
    url,
    marketplaceFetchers,
    20_000,
    marketplaceTrustedOrigins()
  );
  if (!result.ok || typeof result.body !== 'string') {
    throw new Error(result.error ?? `HTTP ${result.status}`);
  }
  return result.body;
}

// 市场事实源在 Crane 云端：baseUrl 来自设置或环境变量，作为第一方可信
// origin 加入白名单；静态白名单仅保留兼容旧条目资产地址的兜底。
const DEFAULT_CLOUD_BASE_URL = 'https://hermix.cssso.com';

function marketplaceBaseUrl(): string {
  const settings = getSettings();
  const fromEnv = process.env.CRANE_MARKETPLACE_BASE_URL?.trim();
  return (
    fromEnv || settings.marketplace.baseUrl || settings.remoteHost.baseUrl || DEFAULT_CLOUD_BASE_URL
  )
    .trim()
    .replace(/\/+$/, '');
}

function marketplaceTrustedOrigins(): string[] {
  const base = marketplaceBaseUrl();
  if (!base) return [];
  try {
    const origin = new URL(base).origin;
    return origin.startsWith('https://') ? [origin] : [];
  } catch {
    return [];
  }
}

ipcMain.handle('marketplace:fetch', async (_event, url: unknown) =>
  fetchMarketplaceText(
    typeof url === 'string' ? url : '',
    marketplaceFetchers,
    8_000,
    marketplaceTrustedOrigins()
  )
);

// 市场同步按需构建：baseUrl 跟随设置，缓存目录与扩展根目录同源
// （appData/crane），dev 与安装版共用一份。
function getMarketplaceSync(): MarketplaceSync {
  return new MarketplaceSync({
    baseUrl: marketplaceBaseUrl(),
    cacheDir: path.join(marketplaceExtensionRoot(), 'marketplace-cache'),
    fetchers: marketplaceFetchers,
    readFile: (file) => fs.readFile(file, 'utf8'),
    writeFile: (file, data) => fs.writeFile(file, data, 'utf8'),
    mkdir: async (dir) => {
      await fs.mkdir(dir, { recursive: true });
    },
  });
}



// 安装根目录与 config.yaml 同源（appData/crane），dev 与安装版共用一份，不会装两遍。
function marketplaceExtensionRoot(): string {
  return path.join(getCraneConfigRoot(app.getPath('appData'), process.platform), 'extensions');
}

function runCommandInDir(
  dir: string,
  command: string,
  args: string[],
  timeoutMs: number
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: { code: number; stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    // shell: true 是因为 Windows 下 npm 只有 npm.cmd，spawn 直接调用会 ENOENT。
    const child = spawn(command, args, { cwd: dir, shell: true, windowsHide: true });
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // 进程可能已经退出，忽略。
      }
      finish({ code: -1, stdout, stderr: `${stderr}\ntimed out after ${timeoutMs}ms` });
    }, timeoutMs);

    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (error) => {
      finish({ code: -1, stdout, stderr: `${stderr}${String(error)}` });
    });
    child.on('close', (code) => {
      finish({ code: code ?? -1, stdout, stderr });
    });
  });
}

ipcMain.handle('marketplace:install-dir', async (event) => {
  requireRegularRendererWindow(event);
  return marketplaceExtensionRoot();
});

ipcMain.handle('marketplace:install', async (event, payload: unknown) => {
  requireRegularRendererWindow(event);
  if (!payload || typeof payload !== 'object') {
    throw new Error('marketplace:install requires a payload');
  }
  const input = payload as {
    id?: unknown;
    version?: unknown;
    files?: unknown;
    installDeps?: unknown;
    installDepsTimeoutMs?: unknown;
  };
  if (typeof input.id !== 'string' || typeof input.version !== 'string') {
    throw new Error('marketplace:install requires id and version');
  }
  if (!Array.isArray(input.files) || input.files.length === 0) {
    throw new Error('marketplace:install requires a non-empty files list');
  }
  const files = input.files.map((raw) => {
    if (!raw || typeof raw !== 'object') {
      throw new Error('marketplace:install received an invalid file entry');
    }
    const file = raw as { path?: unknown; url?: unknown; sha256?: unknown };
    if (typeof file.path !== 'string' || typeof file.url !== 'string') {
      throw new Error('marketplace:install requires path and url for each file');
    }
    return {
      path: file.path,
      url: file.url,
      ...(typeof file.sha256 === 'string' && file.sha256 ? { sha256: file.sha256 } : {}),
    };
  });

  return installMarketplacePackage(
    {
      id: input.id,
      version: input.version,
      files,
      installDeps: input.installDeps === true,
      ...(typeof input.installDepsTimeoutMs === 'number' && input.installDepsTimeoutMs > 0
        ? { installDepsTimeoutMs: input.installDepsTimeoutMs }
        : {}),
    },
    {
      root: marketplaceExtensionRoot(),
      fetchText: fetchMarketplacePackageFile,
      mkdir: async (dir) => {
        await fs.mkdir(dir, { recursive: true });
      },
      writeFile: (file, data) => fs.writeFile(file, data, 'utf8'),
      removeDir: (dir) => fs.rm(dir, { recursive: true, force: true }),
      runCommand: runCommandInDir,
      downloadTimeoutMs: 20_000,
    }
  );
});

// ---- 市场同步与账号投稿 ----

ipcMain.handle('marketplace:index', async () => {
  const state = await getMarketplaceSync().sync();
  const revoked = await fetchRevoked(marketplaceBaseUrl(), marketplaceFetchers);
  return {
    index: state.index,
    stale: state.stale,
    revoked,
    baseUrl: marketplaceBaseUrl(),
  };
});

function broadcastMarketplaceUpdated(indexVersion: number): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send('marketplace:updated', indexVersion);
  }
}

// 每 30 分钟对齐一次云端索引；revision 变化才广播，避免无谓的界面刷新。
let marketplaceLastSeenVersion = 0;

// HTML 预览走自定义协议：srcdoc 会继承渲染层 CSP，挡掉应用里的 CDN 资源，
// 直接 file:// 又被 http 页面拦截，所以经此协议按白名单 token 流式回文件。
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'crane-preview',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

const previewHtmlTokens = new Map<string, { path: string; windowId: number }>();

function grantPreviewHtml(windowId: number, target: string): string {
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  previewHtmlTokens.set(token, { path: target, windowId });
  if (previewHtmlTokens.size > 64) {
    const oldest = previewHtmlTokens.keys().next().value;
    if (oldest !== undefined) previewHtmlTokens.delete(oldest);
  }
  return token;
}

const handleCranePreviewRequest = async (request: { url: string }): Promise<Response> => {
  const url = new URL(request.url);
  const token = url.hostname === 'p' ? url.pathname.replace(/^\//, '') : null;
  const granted = token ? previewHtmlTokens.get(token) : undefined;
  log.info('[crane-preview] handle', request.url, granted ? 'granted' : 'missing');
  if (!token || !granted) {
    return new Response('Preview token expired', { status: 404 });
  }
  // Node 的 ReadStream 不能直接作为 Response body，这里整块读入（≤20MB）。
  const bytes = await fs.readFile(granted.path);
  return new Response(new Uint8Array(bytes), {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
};

void app.whenReady().then(() => {
  // protocol 模块只作用于 default session，而渲染层窗口都在 persist:goose 分区；
  // 不在该 session 上注册的话 iframe 的 crane-preview 请求会 ERR_UNKNOWN_URL_SCHEME。
  for (const targetSession of [session.defaultSession, session.fromPartition('persist:goose')]) {
    targetSession.protocol.handle('crane-preview', handleCranePreviewRequest);
  }
});

void app.whenReady().then(() => {
  setInterval(() => {
    void getMarketplaceSync()
      .sync()
      .then((state) => {
        if (state.stale || !state.index) return;
        if (state.index.version !== marketplaceLastSeenVersion) {
          marketplaceLastSeenVersion = state.index.version;
          broadcastMarketplaceUpdated(state.index.version);
        }
      })
      .catch(() => undefined);
  }, 30 * 60_000);
});

ipcMain.handle('marketplace:submit', async (event, payload: unknown) => {
  requireRegularRendererWindow(event);
  const base = marketplaceBaseUrl();
  if (!base) throw new Error('MARKETPLACE_NOT_CONFIGURED');
  const token = await remoteHostRuntime.accountCloudToken();
  if (!token) throw new Error('ACCOUNT_AUTH_REQUIRED');
  if (!payload || typeof payload !== 'object') {
    throw new Error('marketplace:submit requires a payload');
  }
  const input = payload as {
    dir?: unknown;
    id?: unknown;
    name?: unknown;
    version?: unknown;
    title?: unknown;
    description?: unknown;
    author?: unknown;
    tags?: unknown;
    cmd?: unknown;
    argsTemplate?: unknown;
    installDeps?: unknown;
  };
  if (typeof input.dir !== 'string' || input.dir.trim() === '') {
    throw new Error('marketplace:submit requires dir');
  }
  if (
    typeof input.id !== 'string' ||
    typeof input.name !== 'string' ||
    typeof input.version !== 'string' ||
    typeof input.title !== 'string' ||
    typeof input.description !== 'string'
  ) {
    throw new Error('marketplace:submit requires id, name, version, title and description');
  }
  const files = await collectExtensionFiles(input.dir);
  const submission = buildSubmission(
    {
      id: input.id,
      name: input.name,
      version: input.version,
      title: input.title,
      description: input.description,
      ...(typeof input.author === 'string' && input.author.trim() ? { author: input.author } : {}),
      ...(Array.isArray(input.tags)
        ? { tags: input.tags.filter((tag): tag is string => typeof tag === 'string') }
        : {}),
      ...(typeof input.cmd === 'string' && input.cmd.trim() ? { cmd: input.cmd } : {}),
      ...(Array.isArray(input.argsTemplate)
        ? {
            argsTemplate: input.argsTemplate.filter((arg): arg is string => typeof arg === 'string'),
          }
        : {}),
      ...(input.installDeps === true ? { installDeps: true } : {}),
    },
    files
  );
  return submitToCloud(base, token, submission);
});

ipcMain.handle('preview:pdf-action', async (event, request: PdfActionRequest) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (!request || typeof request !== 'object' || typeof request.filePath !== 'string') {
    throw new Error('preview:pdf-action requires a request object with filePath');
  }
  // 与预览读取同样的路径许可检查：不允许对任意路径做写操作。
  if (
    !isPathInsideAny(request.filePath, rendererReadRoots(senderWindow.id)) &&
    !isGrantedRendererPath(senderWindow.id, request.filePath)
  ) {
    return { ok: false, message: '路径不在允许的目录内' };
  }
  const window = BrowserWindow.fromWebContents(event.sender);
  return runPdfAction(request, window);
});

ipcMain.handle('preview:open', async (event, filePath: string) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (typeof filePath !== 'string' || filePath.length === 0) {
    throw new Error('preview:open requires a file path');
  }
  // 许可根之外、或扩展名不在预览安全白名单内的一律拒绝：openPath 走
  // ShellExecute 的 "open" 动词，对脚本/可执行文件等于直接执行。
  if (
    !isPathInsideAny(filePath, rendererReadRoots(senderWindow.id)) &&
    !isGrantedRendererPath(senderWindow.id, filePath)
  ) {
    return 'blocked: path is outside the allowed directories';
  }
  try {
    const stat = await fs.stat(filePath);
    if (stat.isDirectory()) {
      return shell.openPath(filePath);
    }
  } catch {
    return 'blocked: path does not exist';
  }
  if (!isSafePreviewOpenExtension(filePath)) {
    return 'blocked: this file type cannot be opened from the preview panel';
  }
  return shell.openPath(filePath);
});

ipcMain.handle('preview:show-in-folder', async (event, filePath: string, baseDir?: string) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (typeof filePath !== 'string' || filePath.length === 0) {
    return 'blocked: a file path is required';
  }
  const target = resolvePreviewTarget(filePath, baseDir);
  if (
    (!isPathInsideAny(target, rendererReadRoots(senderWindow.id)) &&
      !isGrantedRendererPath(senderWindow.id, target)) ||
    !fsSync.existsSync(target)
  ) {
    return 'blocked: path is not available';
  }
  shell.showItemInFolder(target);
  return '';
});

ipcMain.handle(
  'preview:context-menu',
  async (
    event,
    filePath: string,
    baseDir: string | undefined,
    labels: { openFolder?: string; openFile?: string } | undefined
  ) => {
    const senderWindow = requireRegularRendererWindow(event);
    if (typeof filePath !== 'string' || filePath.length === 0) return;
    const target = resolvePreviewTarget(filePath, baseDir);
    if (
      (!isPathInsideAny(target, rendererReadRoots(senderWindow.id)) &&
        !isGrantedRendererPath(senderWindow.id, target)) ||
      !fsSync.existsSync(target)
    ) {
      return;
    }

    const menu = Menu.buildFromTemplate([
      {
        label: labels?.openFolder || 'Open containing folder',
        click: () => shell.showItemInFolder(target),
      },
      {
        label: labels?.openFile || 'Open with default app',
        click: () => {
          if (isSafePreviewOpenExtension(target)) {
            void shell.openPath(target);
          } else {
            shell.showItemInFolder(target);
          }
        },
      },
    ]);
    menu.popup({ window: senderWindow });
  }
);

const PREVIEW_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
};

const PREVIEW_TEXT_EXT = new Set([  '.md',
  '.markdown',
  '.txt',
  '.log',
  '.json',
  '.jsonc',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.env',
  '.css',
  '.scss',
  '.less',
  '.html',
  '.htm',
  '.xml',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.sh',
  '.bash',
  '.ps1',
  '.sql',
  '.graphql',
  '.vue',
  '.svelte',
]);

const PREVIEW_BINARY_EXT = new Set([
  '.xlsx',
  '.xlsm',
  '.xls',
  '.docx',
  '.docm',
  '.doc',
  '.pptx',
  '.pptm',
  '.ppt',
  '.odt',
  '.ods',
  '.odp',
  '.zip',
  '.7z',
  '.rar',
  '.gz',
  '.tar',
  '.exe',
  '.dll',
  '.bin',
  '.mp4',
  '.mp3',
  '.wav',
  '.mov',
  '.avi',
  '.mkv',
  '.webm',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
  '.sqlite',
  '.db',
]);

function resolvePreviewTarget(
  filePath: string,
  baseDir?: string
): string {
  const resolved = path.isAbsolute(filePath)
    ? filePath
    : path.resolve(
        typeof baseDir === 'string' && baseDir ? baseDir : app.getPath('home'),
        filePath
      );
  if (path.isAbsolute(filePath) || fsSync.existsSync(resolved)) return resolved;
  // 旧会话可能把相对路径记在另一个 workingDir 下；开发态回退到仓库根，
  // 避免仓库根目录下的文件被解析成当前目录下的同名路径。
  if (!app.isPackaged) {
    const repoRoot = path.resolve(process.cwd(), '..', '..');
    const fromRepo = path.resolve(repoRoot, filePath);
    if (fsSync.existsSync(fromRepo)) return fromRepo;
  }
  return resolved;
}

ipcMain.handle('preview:read', async (event, filePath: string, baseDir?: string) => {
  const senderWindow = requireRegularRendererWindow(event);
  try {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      return { kind: 'error', path: String(filePath), message: 'A file path is required' };
    }
    const target = resolvePreviewTarget(filePath, baseDir);
    if (
      !isPathInsideAny(target, rendererReadRoots(senderWindow.id)) &&
      !isGrantedRendererPath(senderWindow.id, target)
    ) {
      return { kind: 'error', path: target, message: 'Path is outside the allowed directories' };
    }
    const stat = await fs.stat(target);
    if (!stat.isFile()) return { kind: 'unsupported', path: target };
    if (stat.size > 20 * 1024 * 1024) return { kind: 'too-large', path: target };
    const ext = path.extname(target).toLowerCase();

    const imageMime = PREVIEW_IMAGE_MIME[ext];
    if (imageMime) {
      const bytes = await fs.readFile(target);
      return {
        kind: 'image',
        path: target,
        dataUrl: `data:${imageMime};base64,${bytes.toString('base64')}`,
      };
    }
    if (ext === '.pdf') {
      const bytes = await fs.readFile(target);
      return {
        kind: 'pdf',
        path: target,
        dataUrl: `data:application/pdf;base64,${bytes.toString('base64')}`,
      };
    }
    if (ext === '.xlsx' || ext === '.xls' || ext === '.xlsm') {
      const bytes = await fs.readFile(target);
      return {
        kind: 'spreadsheet',
        path: target,
        dataUrl: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${bytes.toString('base64')}`,
      };
    }
    if (ext === '.docx' || ext === '.docm') {
      const bytes = await fs.readFile(target);
      return {
        kind: 'document',
        path: target,
        dataUrl: `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${bytes.toString('base64')}`,
      };
    }
    if (PREVIEW_BINARY_EXT.has(ext)) {
      return { kind: 'binary', path: target };
    }
    if (ext === '.html' || ext === '.htm') {
      // HTML 不做文本高亮预览：默认渲染成页面，源码视图按需切换；
      // 经白名单协议回文件，绕开渲染层 CSP 对 iframe 资源的限制。
      const token = grantPreviewHtml(event.sender.id, target);
      const bytes = await fs.readFile(target);
      const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
      const text = bytes.includes(0)
        ? undefined
        : bytes.subarray(hasBom ? 3 : 0).toString('utf8');
      return {
        kind: 'html',
        path: target,
        srcUrl: `crane-preview://p/${token}`,
        text,
      };
    }
    if (PREVIEW_TEXT_EXT.has(ext) || stat.size < 512 * 1024) {
      // 渲染层整块高亮，超大文本会卡住界面；超过阈值交给系统打开。
      if (stat.size > 2 * 1024 * 1024) {
        return {
          kind: 'too-large',
          path: target,
          message: 'File too large to preview. Open it in the system instead.',
        };
      }
      const bytes = await fs.readFile(target);
      // Unknown small files can still be binary; never render null bytes as text.
      if (bytes.includes(0)) return { kind: 'binary', path: target };
      const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
      const text = bytes.subarray(hasBom ? 3 : 0).toString('utf8');
      return {
        kind: ext === '.md' || ext === '.markdown' ? 'markdown' : 'code',
        path: target,
        text,
        language: ext.replace('.', '') || 'text',
      };
    }
    return { kind: 'unsupported', path: target };
  } catch (error) {
    return { kind: 'error', path: filePath, message: String(error) };
  }
});

ipcMain.handle('open-external', async (event, url: string) => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender) ?? undefined;
  return openExternalUrl(url, senderWindow, getConfiguredGooseLocale());
});

ipcMain.handle('directory-chooser', async (event) => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: os.homedir(),
  });
  if (!result.canceled && result.filePaths.length > 0) {
    // 用户显式选定的目录记入许可集（整棵子树可读）。
    grantRendererPath(BrowserWindow.fromWebContents(event.sender)?.id, result.filePaths[0]);
  }
  return result;
});

ipcMain.handle('add-recent-dir', (_event, dir: string) => {
  if (dir) {
    addRecentDir(dir);
  }
});

ipcMain.handle('list-recent-dirs', () => {
  return loadRecentDirs();
});

ipcMain.handle('list-git-worktree-dirs', async (_event, dir: string) => {
  return await listGitWorktreeDirs(dir);
});

ipcMain.handle('frosted-background:get', () => getFrostedBackgroundState());

ipcMain.handle(
  'frosted-background:read',
  async (): Promise<FrostedBackgroundReadResult | null> => {
    const state = getFrostedBackgroundState();
    if (state.mode !== 'custom' || !state.fileName) return null;
    try {
      const filePath = path.join(frostedBackgroundDir(), state.fileName);
      const data = await fs.readFile(filePath);
      return {
        data,
        mimeType: mimeTypeForBackground(state.fileName),
        fileName: state.fileName,
      };
    } catch (error) {
      console.error('Failed to read frosted background video:', error);
      return null;
    }
  }
);

ipcMain.handle(
  'frosted-background:pick',
  async (event): Promise<PickFrostedBackgroundResult> => {
    const browserWindow = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = {
      title: 'Choose a background video',
      properties: ['openFile'],
      filters: [{ name: 'Video', extensions: ['mp4', 'webm', 'm4v'] }],
    };
    const result = browserWindow
      ? await dialog.showOpenDialog(browserWindow, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, reason: 'canceled' };
    }

    const sourcePath = result.filePaths[0];
    const extension = path.extname(sourcePath).toLowerCase();
    if (!FROSTED_BACKGROUND_EXTENSIONS.has(extension)) {
      return { ok: false, reason: 'unsupported' };
    }

    try {
      const stat = await fs.stat(sourcePath);
      if (!stat.isFile()) {
        return { ok: false, reason: 'unsupported' };
      }
      if (stat.size > FROSTED_BACKGROUND_MAX_BYTES) {
        return {
          ok: false,
          reason: 'too-large',
          maxBytes: FROSTED_BACKGROUND_MAX_BYTES,
        };
      }

      const directory = frostedBackgroundDir();
      await fs.mkdir(directory, { recursive: true });
      const fileName = `frosted-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}${extension}`;
      await fs.copyFile(sourcePath, path.join(directory, fileName));

      const next: FrostedBackgroundSetting = {
        mode: 'custom',
        fileName,
        originalName: path.basename(sourcePath),
        size: stat.size,
        updatedAt: Date.now(),
      };
      updateSettings((settings) => {
        settings.frostedBackground = next;
      });

      const state = getFrostedBackgroundState();
      broadcastFrostedBackground(state);
      void cleanupFrostedBackgroundFiles();
      return { ok: true, state };
    } catch (error) {
      console.error('Failed to set frosted background video:', error);
      return { ok: false, reason: 'copy-failed' };
    }
  }
);

ipcMain.handle('frosted-background:clear', async () => {
  updateSettings((settings) => {
    settings.frostedBackground = { mode: 'default', builtin: 'rain' };
  });
  const state = getFrostedBackgroundState();
  broadcastFrostedBackground(state);
  void cleanupFrostedBackgroundFiles();
  return state;
});

ipcMain.handle(
  'frosted-background:set-builtin',
  async (_event, builtin: unknown): Promise<FrostedBackgroundState> => {
    const next: FrostedBuiltinBackground =
      builtin === 'galaxy' ? 'galaxy' : 'rain';
    updateSettings((settings) => {
      settings.frostedBackground = { mode: 'default', builtin: next };
    });
    const state = getFrostedBackgroundState();
    broadcastFrostedBackground(state);
    void cleanupFrostedBackgroundFiles();
    return state;
  }
);

ipcMain.handle('get-setting', (event, key: SettingKey) => {
  // externalGoosed 携带后端共享密钥，只允许已注册的常规聊天窗口读取
  // （launcher / standalone-app 等未注册窗口仍可读主题等普通设置）。
  if (key === 'externalGoosed') {
    requireRegularRendererWindow(event);
  }
  const settings = getSettings();
  return settings[key];
});

// Valid setting keys for runtime validation
const validSettingKeys: Set<string> = new Set([
  'showMenuBarIcon',
  'showDockIcon',
  'enableWakelock',
  'enableNotifications',
  'spellcheckEnabled',
  'externalGoosed',
  'globalShortcut',
  'keyboardShortcuts',
  'theme',
  'terminalScreenEnabled',
  'frostedBackground',
  'useSystemTheme',
  'language',
  'responseStyle',
  'seenAnnouncementIds',
  'disableAutoDownload',
  'recentModels',
  'showThinking',
  'autoSaveEpisodes',
  'memoryExpiryDays',
  'hideWindowOnScreenshot',
  'remoteHost',
]);

ipcMain.handle('set-setting', (_event, key: SettingKey, value: unknown) => {
  // Validate key at runtime to prevent prototype pollution
  if (!validSettingKeys.has(key)) {
    console.error(`Invalid setting key rejected: ${key}`);
    return;
  }

  if (key === 'language' && !isValidLanguageSetting(value)) {
    console.error(`Invalid language setting rejected: ${String(value)}`);
    return;
  }

  if (key === 'remoteHost' && !isRemoteHostSettings(value)) {
    console.error('Invalid Remote Host settings rejected');
    return;
  }

  const settings = getSettings();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (settings as any)[key] = value;
  atomicWriteFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));

  if (key === 'language') {
    appConfig.GOOSE_LOCALE = getConfiguredGooseLocale();
    setUpdaterLocale(getConfiguredGooseLocale());
  }

  // Re-register shortcuts if keyboard shortcuts changed
  if (key === 'keyboardShortcuts') {
    registerGlobalShortcuts();
  }

  if (key === 'disableAutoDownload') {
    setAutoDownloadDisabled(value as boolean);
  }

  if (key === 'terminalScreenEnabled') {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('terminal-screen-changed', value);
    }
  }
});

ipcMain.handle('get-secret-key', (event) => {
  const windowId = BrowserWindow.fromWebContents(event.sender)?.id;
  if (!windowId) {
    return null;
  }
  return gooseServeLeases.getSecretKey(windowId) ?? null;
});

ipcMain.handle('get-acp-url', async (event) => {
  const windowId = BrowserWindow.fromWebContents(event.sender)?.id;
  if (!windowId) {
    return null;
  }
  return gooseServeLeases.getAcpUrl(windowId) ?? null;
});

// 自绘标题栏的窗口控制（frame:false 后原生按钮没了）。
ipcMain.on('window-controls:minimize', (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize();
});
ipcMain.on('window-controls:maximize-toggle', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  if (win.isMaximized()) {
    win.unmaximize();
  } else {
    win.maximize();
  }
});
ipcMain.on('window-controls:close', (event) => {
  BrowserWindow.fromWebContents(event.sender)?.close();
});

// Handle menu bar icon visibility
ipcMain.handle('set-menu-bar-icon', async (_event, show: boolean) => {
  updateSettings((s) => {
    s.showMenuBarIcon = show;
  });

  if (show) {
    createTray();
  } else {
    destroyTray();
  }
  return true;
});

ipcMain.handle('get-menu-bar-icon-state', () => {
  try {
    const settings = getSettings();
    return settings.showMenuBarIcon ?? true;
  } catch (error) {
    console.error('Error getting menu bar icon state:', error);
    return true;
  }
});

// Handle dock icon visibility (macOS only)
ipcMain.handle('set-dock-icon', async (_event, show: boolean) => {
  if (process.platform !== 'darwin') return false;

  const settings = getSettings();
  updateSettings((s) => {
    s.showDockIcon = show;
  });

  if (show) {
    app.dock?.show();
  } else {
    // Only hide the dock if we have a menu bar icon to maintain accessibility
    if (settings.showMenuBarIcon) {
      app.dock?.hide();
      setTimeout(() => {
        focusWindow();
      }, 50);
    }
  }
  return true;
});

ipcMain.handle('get-dock-icon-state', () => {
  try {
    if (process.platform !== 'darwin') return true;
    const settings = getSettings();
    return settings.showDockIcon ?? true;
  } catch (error) {
    console.error('Error getting dock icon state:', error);
    return true;
  }
});

// Handle opening system notifications preferences
ipcMain.handle('open-notifications-settings', async () => {
  try {
    if (process.platform === 'darwin') {
      spawn('open', ['x-apple.systempreferences:com.apple.preference.notifications']);
      return true;
    } else if (process.platform === 'win32') {
      // Windows: Open notification settings in Settings app
      spawn('ms-settings:notifications', { shell: true });
      return true;
    } else if (process.platform === 'linux') {
      // Linux: Try different desktop environments
      function canSpawn(cmd: string): boolean {
        try {
          execFileSync('which', [cmd], { stdio: 'ignore' });
          return true;
        } catch {
          return false;
        }
      }

      // GNOME
      if (canSpawn('gnome-control-center')) {
        spawn('gnome-control-center', ['notifications']);
        return true;
      }

      // KDE Plasma
      if (canSpawn('systemsettings5')) {
        spawn('systemsettings5', ['kcm_notifications']);
        return true;
      }

      // XFCE
      if (canSpawn('xfce4-settings-manager')) {
        spawn('xfce4-settings-manager', ['--socket-id=notifications']);
        return true;
      }

      console.warn('Could not find a suitable settings application for Linux');
      return false;
    } else {
      console.warn(
        `Opening notification settings is not supported on platform: ${process.platform}`
      );
      return false;
    }
  } catch (error) {
    console.error('Error opening notification settings:', error);
    return false;
  }
});

// Handle wakelock setting
ipcMain.handle('set-wakelock', async (_event, enable: boolean) => {
  updateSettings((s) => {
    s.enableWakelock = enable;
  });

  // Stop all existing power save blockers when disabling the setting
  if (!enable) {
    for (const [windowId, blockerId] of windowPowerSaveBlockers.entries()) {
      try {
        powerSaveBlocker.stop(blockerId);
        console.log(
          `[Main] Stopped power save blocker ${blockerId} for window ${windowId} due to wakelock setting disabled`
        );
      } catch (error) {
        console.error(
          `[Main] Failed to stop power save blocker ${blockerId} for window ${windowId}:`,
          error
        );
      }
    }
    windowPowerSaveBlockers.clear();
  }

  return true;
});

ipcMain.handle('get-wakelock-state', () => {
  try {
    const settings = getSettings();
    return settings.enableWakelock ?? false;
  } catch (error) {
    console.error('Error getting wakelock state:', error);
    return false;
  }
});

ipcMain.handle('set-spellcheck', async (_event, enable: boolean) => {
  updateSettings((s) => {
    s.spellcheckEnabled = enable;
  });
  return true;
});

ipcMain.handle('get-spellcheck-state', () => {
  try {
    const settings = getSettings();
    return settings.spellcheckEnabled ?? true;
  } catch (error) {
    console.error('Error getting spellcheck state:', error);
    return true;
  }
});

ipcMain.handle('is-any-window-focused', () => {
  return BrowserWindow.getFocusedWindow() !== null;
});

ipcMain.handle('get-is-fullscreen', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return win?.isFullScreen() ?? false;
});

// Add file/directory selection handler
ipcMain.handle('select-file-or-directory', async (event, defaultPath?: string) => {
  const dialogOptions: OpenDialogOptions = {
    properties: process.platform === 'darwin' ? ['openFile', 'openDirectory'] : ['openFile'],
  };

  // Set default path if provided
  if (defaultPath) {
    // Expand tilde to home directory
    const expandedPath = expandTilde(defaultPath);

    // Check if the path exists
    try {
      const stats = await fs.stat(expandedPath);
      if (stats.isDirectory()) {
        dialogOptions.defaultPath = expandedPath;
      } else {
        dialogOptions.defaultPath = path.dirname(expandedPath);
      }
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (error) {
      // If path doesn't exist, fall back to home directory and log error
      console.error(`Default path does not exist: ${expandedPath}, falling back to home directory`);
      dialogOptions.defaultPath = os.homedir();
    }
  }

  const result = (await dialog.showOpenDialog(dialogOptions)) as unknown as OpenDialogReturnValue;

  if (!result.canceled && result.filePaths.length > 0) {
    // 用户显式选定的路径记入许可集（preview 等可读）。
    grantRendererPath(BrowserWindow.fromWebContents(event.sender)?.id, result.filePaths[0]);
    return result.filePaths[0];
  }
  return null;
});

ipcMain.handle('select-recipe-file', async (event) => {
  const senderWindow = requireRegularRendererWindow(event);
  const pathRoot = appConfig.GOOSE_PATH_ROOT as string | undefined;
  const recipeDirectory = pathRoot
    ? path.join(pathRoot, 'config', 'recipes')
    : path.join(os.homedir(), '.config', 'goose', 'recipes');
  let defaultPath = os.homedir();
  try {
    if ((await fs.stat(recipeDirectory)).isDirectory()) {
      defaultPath = recipeDirectory;
    }
  } catch {
    // The recipe directory is optional; the native picker falls back to the home directory.
  }

  const strings = dialogT();
  const result = await dialog.showOpenDialog(senderWindow, {
    title: strings.selectWorkflowTitle,
    defaultPath,
    properties: ['openFile'],
    filters: [{ name: strings.workflowFileFilter, extensions: ['yaml', 'yml'] }],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return readSelectedRecipe(result.filePaths[0]);
});

const hintsFileAccess = new HintsFileAccess();

ipcMain.handle('read-goosehints', async (event) => {
  const senderWindow = requireRegularRendererWindow(event);
  const directory = resolveMemoryWorkingDirectory(senderWindow.id);
  if (!directory) {
    return { file: '', filePath: '', error: 'No working directory is available', found: false };
  }
  return hintsFileAccess.read(directory);
});

ipcMain.handle('write-goosehints', async (event, content) => {
  const senderWindow = requireRegularRendererWindow(event);
  const directory = resolveMemoryWorkingDirectory(senderWindow.id);
  if (!directory) return false;
  return hintsFileAccess.write(directory, content);
});

// Memory Inspector: read/write the engine's goose-memory category files.
// Paths are confined to Crane's config memory dir (global) or the window's
// bound working directory (local); category names follow the engine rules.
const craneConfigRoot = getCraneConfigRoot(app.getPath('appData'), process.platform);
const memoryAccess = new MemoryAccess({ configRoot: craneConfigRoot });
const globalHintsFileAccess = new GlobalHintsFileAccess({ configRoot: craneConfigRoot });

function parseGlobalHintsFile(value: unknown): GlobalHintsFile {
  return value === 'agents' ? 'agents' : 'hints';
}

ipcMain.handle('globalHints:read', async (event, file: unknown) => {
  requireRegularRendererWindow(event);
  return globalHintsFileAccess.read(parseGlobalHintsFile(file));
});

ipcMain.handle('globalHints:write', async (event, file: unknown, content: unknown) => {
  requireRegularRendererWindow(event);
  if (typeof content !== 'string') return false;
  return globalHintsFileAccess.write(parseGlobalHintsFile(file), content);
});

// A window may follow a remote backend whose working directory differs from the
// directory it was opened with. The renderer registers that session directory;
// main process only accepts the window-bound path or the active backend path.
const sessionMemoryDirectories = new Map<number, string>();

function resolveMemoryWorkingDirectory(windowId: number): string | null {
  return sessionMemoryDirectories.get(windowId) ?? desktopFileAccess.getWorkingDirectory(windowId);
}

/**
 * Restart the local Crane engine for one window after it exited or never became
 * ready. External backends are not managed here.
 */
async function restartLocalBackendForWindow(
  windowId: number
): Promise<{ ok: boolean; error?: string }> {
  const settings = getSettings();
  if (settings.externalGoosed?.enabled) {
    return { ok: false, error: 'External backend is managed outside Crane' };
  }

  const existing = gooseServeLeases.get(windowId);
  if (existing && !existing.exited) {
    return { ok: true };
  }
  if (existing) {
    await gooseServeLeases.cleanupLease(existing);
  }

  const workingDir =
    sessionMemoryDirectories.get(windowId) ??
    desktopFileAccess.getWorkingDirectory(windowId) ??
    app.getPath('home');
  const localCertificateTrust = trustBackendCertificate('127.0.0.1', null);

  try {
    const loginShellPath = await getLoginShellPath(log);
    const result = await startGooseServe({
      serverSecret: GENERATED_SECRET,
      dir: workingDir,
      tls: true,
      env: {
        GOOSE_PATH_ROOT: appConfig.GOOSE_PATH_ROOT as string | undefined,
      },
      loginShellPath,
      isPackaged: app.isPackaged,
      resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
      logger: log,
      diagnosticsDir: STARTUP_LOGS_DIR,
      readinessFetch: net.fetch as unknown as typeof globalThis.fetch,
    });

    if (!result.certFingerprint) {
      await result.cleanup();
      throw new Error('Crane engine started with TLS but did not return a certificate fingerprint');
    }
    const fingerprint = normalizeFingerprint(result.certFingerprint);
    if (
      localCertificateTrust.trust.fingerprint &&
      localCertificateTrust.trust.fingerprint !== fingerprint
    ) {
      await result.cleanup();
      throw new Error('Crane engine TLS certificate fingerprint did not match readiness probe');
    }
    localCertificateTrust.trust.fingerprint = fingerprint;

    const cleanup = result.cleanup;
    result.cleanup = async () => {
      try {
        await cleanup();
      } finally {
        localCertificateTrust.release();
      }
    };

    const lease = gooseServeLeases.create(result, GENERATED_SECRET);
    gooseServeLeases.attachWindow(windowId, lease);
    void syncAccountModelsToEngines([lease.acpUrl]);
    return { ok: true };
  } catch (error) {
    localCertificateTrust.release();
    log.error('Failed to restart Crane engine', error);
    return { ok: false, error: errorMessage(error) };
  }
}

ipcMain.handle('restart-backend', async (event) => {
  const senderWindow = requireRegularRendererWindow(event);
  return restartLocalBackendForWindow(senderWindow.id);
});


function parseMemoryScope(value: unknown): MemoryScope {
  return value === 'local' ? 'local' : 'global';
}

ipcMain.handle('memory:registerSessionDirectory', async (event, directory: unknown) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) return false;
  const normalized = path.resolve(directory);
  if (!fsSync.existsSync(normalized) || !fsSync.statSync(normalized).isDirectory()) return false;

  // 最近打开过的目录也视为已授权：同一窗口可能打开来自不同项目的会话，
  // 窗口绑定目录不一定是该会话的 workingDir。
  const recent = loadRecentDirs().map((dir) => path.resolve(dir));
  if (recent.includes(normalized)) {
    sessionMemoryDirectories.set(senderWindow.id, normalized);
    return true;
  }

  const bound = desktopFileAccess.getWorkingDirectory(senderWindow.id);
  if (bound && path.resolve(bound) === normalized) {
    sessionMemoryDirectories.set(senderWindow.id, normalized);
    return true;
  }

  const backend = getActiveExternalBackend(getSettings());
  const backendDir = backend?.workingDir?.trim();
  if (backendDir && path.resolve(backendDir) === normalized) {
    sessionMemoryDirectories.set(senderWindow.id, normalized);
    return true;
  }

  return false;
});

ipcMain.handle('memory:list', async (event, scope: unknown) => {
  const senderWindow = requireRegularRendererWindow(event);
  const resolvedScope = parseMemoryScope(scope);
  const workingDir =
    resolvedScope === 'local' ? resolveMemoryWorkingDirectory(senderWindow.id) : null;
  return memoryAccess.listCategories(resolvedScope, workingDir);
});

ipcMain.handle('memory:read', async (event, category: string, scope: unknown) => {
  const senderWindow = requireRegularRendererWindow(event);
  const resolvedScope = parseMemoryScope(scope);
  if (!/^[A-Za-z0-9._-]+$/.test(category)) return null;
  const workingDir =
    resolvedScope === 'local' ? resolveMemoryWorkingDirectory(senderWindow.id) : null;
  return memoryAccess.readCategory(category, resolvedScope, workingDir);
});

ipcMain.handle(
  'memory:write',
  async (event, category: string, scope: unknown, content: string) => {
    const senderWindow = requireRegularRendererWindow(event);
    const resolvedScope = parseMemoryScope(scope);
    if (!/^[A-Za-z0-9._-]+$/.test(category) || typeof content !== 'string') return false;
    const workingDir =
      resolvedScope === 'local' ? resolveMemoryWorkingDirectory(senderWindow.id) : null;
    return memoryAccess.writeCategory(category, resolvedScope, content, workingDir);
  }
);

ipcMain.handle('memory:delete', async (event, category: string, scope: unknown) => {
  const senderWindow = requireRegularRendererWindow(event);
  const resolvedScope = parseMemoryScope(scope);
  if (!/^[A-Za-z0-9._-]+$/.test(category)) return false;
  const workingDir =
    resolvedScope === 'local' ? resolveMemoryWorkingDirectory(senderWindow.id) : null;
  return memoryAccess.deleteCategory(category, resolvedScope, workingDir);
});

ipcMain.handle('memory:ensureMeta', async (event, scope: unknown) => {
  const senderWindow = requireRegularRendererWindow(event);
  const resolvedScope = parseMemoryScope(scope);
  const workingDir =
    resolvedScope === 'local' ? resolveMemoryWorkingDirectory(senderWindow.id) : null;
  return memoryAccess.ensureMeta(resolvedScope, workingDir);
});

function isValidEpisode(value: unknown): value is MemoryEpisode {
  if (typeof value !== 'object' || value === null) return false;
  const episode = value as Partial<MemoryEpisode>;
  return (
    typeof episode.id === 'string' &&
    /^[A-Za-z0-9_-]+$/.test(episode.id) &&
    typeof episode.title === 'string' &&
    typeof episode.summary === 'string' &&
    Array.isArray(episode.tags) &&
    episode.tags.every((tag: unknown) => typeof tag === 'string') &&
    typeof episode.createdAt === 'string' &&
    (episode.source === 'manual' || episode.source === 'session')
  );
}

ipcMain.handle('memory:listEpisodes', async (event, scope: unknown) => {
  const senderWindow = requireRegularRendererWindow(event);
  const resolvedScope = parseMemoryScope(scope);
  const workingDir =
    resolvedScope === 'local' ? resolveMemoryWorkingDirectory(senderWindow.id) : null;
  return memoryAccess.listEpisodes(resolvedScope, workingDir);
});

ipcMain.handle('memory:addEpisode', async (event, episode: unknown, scope: unknown) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (!isValidEpisode(episode)) return false;
  const resolvedScope = parseMemoryScope(scope);
  const workingDir =
    resolvedScope === 'local' ? resolveMemoryWorkingDirectory(senderWindow.id) : null;
  return memoryAccess.addEpisode(episode, resolvedScope, workingDir);
});

ipcMain.handle('memory:upsertEpisode', async (event, episode: unknown, scope: unknown) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (!isValidEpisode(episode)) return false;
  const resolvedScope = parseMemoryScope(scope);
  const workingDir =
    resolvedScope === 'local' ? resolveMemoryWorkingDirectory(senderWindow.id) : null;
  return memoryAccess.upsertEpisode(episode, resolvedScope, workingDir);
});

ipcMain.handle('memory:deleteEpisode', async (event, id: unknown, scope: unknown) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) return false;
  const resolvedScope = parseMemoryScope(scope);
  const workingDir =
    resolvedScope === 'local' ? resolveMemoryWorkingDirectory(senderWindow.id) : null;
  return memoryAccess.deleteEpisode(id, resolvedScope, workingDir);
});

// Native picker tailored for session imports: shows hidden files (so users can
// reach `~/.claude/projects/...` or `~/.pi/agent/sessions/...`), filters for
// .json/.jsonl, and returns the file's contents inline so the renderer doesn't
// need a separate read step.
ipcMain.handle('select-import-session-file', async () => {
  const strings = dialogT();
  const result = (await dialog.showOpenDialog({
    title: strings.importSessionTitle,
    defaultPath: os.homedir(),
    properties: ['openFile', 'showHiddenFiles'],
    filters: [
      { name: strings.sessionFileFilter, extensions: ['json', 'jsonl'] },
      { name: strings.allFilesFilter, extensions: ['*'] },
    ],
  })) as unknown as OpenDialogReturnValue;

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  const filePath = result.filePaths[0];
  try {
    const contents = await fs.readFile(filePath, 'utf8');
    return { filePath, contents };
  } catch (err) {
    return { filePath, contents: '', error: errorMessage(err) };
  }
});

ipcMain.handle('check-ollama', async () => {
  // Probe the local Ollama server instead of grepping process lists: works on
  // Windows/macOS/Linux and also covers Ollama started as a service.
  try {
    const response = await net.fetch('http://127.0.0.1:11434/api/tags', {
      signal: AbortSignal.timeout(1500),
    });
    return response.ok;
  } catch {
    return false;
  }
});

// ACP 的自定义提供商 DTO 没有 supports_vision 字段，引擎会把图片当成
// “模型不支持视觉”丢弃。这里直接改写引擎的 custom_providers/<id>.json，
// 让下次加载（更新提供商或重启应用）时带上视觉标记。
function customProvidersDir(): string {
  const root =
    process.platform === 'win32'
      ? path.join(app.getPath('appData'), 'Crane', 'crane')
      : path.join(app.getPath('appData'), 'crane');
  return path.join(root, 'config', 'custom_providers');
}

ipcMain.handle(
  'set-custom-provider-vision',
  async (_event, providerId: string, vision: unknown) => {
    if (!/^[A-Za-z0-9._-]+$/.test(providerId)) return false;
    const value: Record<string, boolean> | boolean =
      typeof vision === 'boolean'
        ? vision
        : vision && typeof vision === 'object'
          ? (vision as Record<string, boolean>)
          : true;
    return writeCustomProviderVision(customProvidersDir(), providerId, value);
  }
);

ipcMain.handle('write-file', async (event, filePath, content) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (typeof filePath !== 'string' || typeof content !== 'string') return false;
  try {
    // Expand tilde to home directory
    const expandedPath = expandTilde(filePath);
    if (
      !isPathInsideAny(expandedPath, rendererWriteRoots(senderWindow.id)) &&
      !isGrantedRendererPath(senderWindow.id, expandedPath)
    ) {
      console.error('Rejected write outside allowed directories:', expandedPath);
      return false;
    }
    await fs.writeFile(expandedPath, content, { encoding: 'utf8' });
    return true;
  } catch (error) {
    console.error('Error writing to file:', error);
    return false;
  }
});

// MCP App 在沙箱 iframe 里不能自己调 showDirectoryPicker / 写二进制：由宿主选目录并代写。
ipcMain.handle('write-files-to-directory', async (event, directory, files) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (typeof directory !== 'string' || !Array.isArray(files)) {
    return { ok: false, written: 0, error: 'Invalid parameters' };
  }
  const expandedDir = expandTilde(directory);
  if (
    !isPathInsideAny(expandedDir, rendererWriteRoots(senderWindow.id)) &&
    !isGrantedRendererPath(senderWindow.id, expandedDir)
  ) {
    return { ok: false, written: 0, error: 'Directory is not allowed' };
  }
  let written = 0;
  try {
    for (const entry of files) {
      const rawName = (entry as { name?: unknown })?.name;
      const rawBase64 = (entry as { base64?: unknown })?.base64;
      if (typeof rawName !== 'string' || typeof rawBase64 !== 'string') {
        return { ok: false, written, error: 'Invalid file entry' };
      }
      const name = rawName.trim();
      if (!name || name === '.' || name === '..' || name !== path.basename(name) || /[\\/]/.test(name)) {
        return { ok: false, written, error: `Invalid file name: ${rawName}` };
      }
      const target = path.join(expandedDir, name);
      if (!isPathInsideAny(target, [expandedDir])) {
        return { ok: false, written, error: `Invalid file name: ${rawName}` };
      }
      await fs.writeFile(target, Buffer.from(rawBase64, 'base64'));
      written += 1;
    }
    return { ok: true, written };
  } catch (error) {
    console.error('Error writing files to directory:', error);
    return {
      ok: false,
      written,
      error: error instanceof Error ? error.message : String(error),
    };
  }
});

// 应用点「选择文件夹」时，由宿主把该目录里当前模式支持的文件读进沙箱 iframe。
ipcMain.handle('read-files-from-directory', async (event, directory, options) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (typeof directory !== 'string') return { ok: false, files: [], error: 'Invalid parameters' };
  const expandedDir = expandTilde(directory);
  if (
    !isPathInsideAny(expandedDir, rendererReadRoots(senderWindow.id)) &&
    !isGrantedRendererPath(senderWindow.id, expandedDir)
  ) {
    return { ok: false, files: [], error: 'Directory is not allowed' };
  }
  const rawExtensions = (options as { extensions?: unknown })?.extensions;
  const extensions = Array.isArray(rawExtensions)
    ? rawExtensions
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.toLowerCase())
    : [];
  const imageOnly = (options as { imageOnly?: unknown })?.imageOnly === true;
  const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg']);
  const MAX_FILE_BYTES = 256 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
  try {
    const entries = await fs.readdir(expandedDir, { withFileTypes: true });
    const files: Array<{ name: string; size: number; lastModified: number; dataBase64: string }> =
      [];
    let total = 0;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!extensions.includes(ext) && !(imageOnly && imageExtensions.has(ext))) continue;
      const full = path.join(expandedDir, entry.name);
      const stat = await fs.stat(full);
      if (stat.size > MAX_FILE_BYTES || total + stat.size > MAX_TOTAL_BYTES) continue;
      const buf = await fs.readFile(full);
      total += buf.length;
      files.push({
        name: entry.name,
        size: stat.size,
        lastModified: stat.mtimeMs,
        dataBase64: buf.toString('base64'),
      });
    }
    return { ok: true, files };
  } catch (error) {
    return { ok: false, files: [], error: error instanceof Error ? error.message : String(error) };
  }
});

// 应用内「下载」走宿主：弹系统保存对话框并写文件，绕开沙箱 iframe 的下载限制。
ipcMain.handle('save-file-as', async (event, options) => {
  const senderWindow = requireRegularRendererWindow(event);
  const rawBase64 = (options as { base64?: unknown })?.base64;
  if (typeof rawBase64 !== 'string') return { canceled: true };
  const rawName = (options as { suggestedName?: unknown })?.suggestedName;
  const suggestedName =
    typeof rawName === 'string' && rawName.trim() ? path.basename(rawName.trim()) : 'download';
  const result = await dialog.showSaveDialog(senderWindow, {
    defaultPath: path.join(app.getPath('downloads'), suggestedName),
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  await fs.writeFile(result.filePath, Buffer.from(rawBase64, 'base64'));
  grantRendererPath(senderWindow.id, result.filePath);
  return { canceled: false, filePath: result.filePath };
});

// Enhanced file operations
ipcMain.handle('ensure-directory', async (event, dirPath) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (typeof dirPath !== 'string') return false;
  try {
    // Expand tilde to home directory
    const expandedPath = expandTilde(dirPath);
    if (
      !isPathInsideAny(expandedPath, rendererWriteRoots(senderWindow.id)) &&
      !isGrantedRendererPath(senderWindow.id, expandedPath)
    ) {
      console.error('Rejected directory creation outside allowed directories:', expandedPath);
      return false;
    }

    await fs.mkdir(expandedPath, { recursive: true });
    return true;
  } catch (error) {
    console.error('Error creating directory:', error);
    return false;
  }
});

ipcMain.handle('list-files', async (event, dirPath, extension) => {
  const senderWindow = requireRegularRendererWindow(event);
  if (typeof dirPath !== 'string') return [];
  try {
    // Expand tilde to home directory
    const expandedPath = expandTilde(dirPath);
    // 只读列举，许可根比写宽：还包含 home 的父目录（@ 文件扫描在
    // 没有工作目录时的兜底起点），但仍然挡住系统目录与其它盘符。
    if (
      !isPathInsideAny(expandedPath, [
        ...rendererReadRoots(senderWindow.id),
        defaultFileScanRoot(),
      ])
    ) {
      return [];
    }

    const files = await fs.readdir(expandedPath);
    if (typeof extension === 'string' && extension) {
      return files.filter((file) => file.endsWith(extension));
    }
    return files;
  } catch (error) {
    console.error('Error listing files:', error);
    return [];
  }
});

ipcMain.handle('show-message-box', async (_event, options) => {
  return dialog.showMessageBox(options);
});

ipcMain.handle('show-save-dialog', async (event, options) => {
  const result = await dialog.showSaveDialog(options);
  // 用户在保存对话框里显式选定的路径记入许可集（write-file 等可写）。
  if (!result.canceled && result.filePath) {
    grantRendererPath(BrowserWindow.fromWebContents(event.sender)?.id, result.filePath);
  }
  return result;
});

ipcMain.handle('get-allowed-extensions', async () => {
  return await getAllowList();
});

const createNewWindow = async (app: App, dir?: string | null) => {
  const recentDirs = loadRecentDirs();
  const openDir = dir || (recentDirs.length > 0 ? recentDirs[0] : undefined);
  return await createChat(app, { dir: openDir });
};

const focusWindow = () => {
  const windows = BrowserWindow.getAllWindows().filter((win) => !isScreenshotWindow(win));
  if (windows.length > 0) {
    windows.forEach((win) => {
      win.show();
    });
    windows[windows.length - 1].webContents.send('focus-input');
  } else {
    createNewWindow(app);
  }
};

const registerGlobalShortcuts = () => {
  globalShortcut.unregisterAll();

  const settings = getSettings();
  const shortcuts = getKeyboardShortcuts(settings);

  if (shortcuts.focusWindow) {
    try {
      globalShortcut.register(shortcuts.focusWindow, () => {
        focusWindow();
      });
    } catch (e) {
      console.error('Error registering focus window hotkey:', e);
    }
  }

  if (shortcuts.quickLauncher) {
    try {
      globalShortcut.register(shortcuts.quickLauncher, () => {
        createLauncher();
      });
    } catch (e) {
      console.error('Error registering launcher hotkey:', e);
    }
  }

  if (shortcuts.screenshot) {
    try {
      globalShortcut.register(shortcuts.screenshot, () => {
        void startScreenshotCapture();
      });
    } catch (e) {
      console.error('Error registering screenshot hotkey:', e);
    }
  }
};

async function appMain() {
  powerMonitor.on('resume', () => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('system-resume');
      }
    }
  });

  const rendererSession = session.fromPartition('persist:goose');
  await configureProxy(session.defaultSession, rendererSession);

  // Ensure Windows shims are available before any MCP processes are spawned
  await ensureWinShims();

  registerUpdateIpcHandlers();

  // 检查更新由 UpdateSection 的 check-for-updates IPC 走自有服务器 feed；
  // 旧的 GitHub 弹窗检查（check-github-update）已移除，避免双版本源。

  // Handle microphone permission requests
  // Only the capabilities Crane actually uses are granted: the renderer needs
  // the microphone for dictation/live voice, notifications, clipboard access and
  // fullscreen/pointer lock for embedded app views. Everything else (geolocation,
  // USB/serial/HID, MIDI, screen capture…) is denied instead of defaulting to yes.
  const allowedPermissions = new Set([
    'media',
    'notifications',
    'clipboard-read',
    'clipboard-sanitized-write',
    'fullscreen',
    'pointerLock',
  ]);
  // 挂到所有实际承载渲染层的 session：窗口统一用 persist:goose 分区，
  // 之前只设置 defaultSession 导致白名单对真实 UI 完全不生效。
  for (const targetSession of [session.defaultSession, rendererSession]) {
    targetSession.setPermissionCheckHandler((_webContents, permission) =>
      allowedPermissions.has(permission)
    );
    targetSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(allowedPermissions.has(permission));
    });
  }

  // Add CSP headers to the renderer's own documents, recomputed on every
  // response so external backend settings take effect without restarting the app.
  rendererSession.webRequest.onHeadersReceived((details, callback) => {
    if (!shouldApplyRendererCsp(details.resourceType)) {
      callback({});
      return;
    }
    const currentSettings = getSettings();
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': buildCSP(
          getExternalBackendForCsp(currentSettings),
          Boolean(MAIN_WINDOW_VITE_DEV_SERVER_URL)
        ),
      },
    });
  });

  // Migrate old settings format if needed (one-time migration)
  const settings = getSettings();
  if (!settings.keyboardShortcuts && settings.globalShortcut !== undefined) {
    updateSettings((s) => {
      s.keyboardShortcuts = getKeyboardShortcuts(s);
      delete s.globalShortcut;
    });
  }

  // Register global shortcuts based on settings
  registerGlobalShortcuts();

  initScreenshotController({
    preloadPath: path.join(__dirname, 'preload.js'),
    getAppUrl,
    getBaseAdditionalArguments: () => ({
      ...appConfig,
      GOOSE_LOCALE: getConfiguredGooseLocale(),
    }),
    getLocale: () => getConfiguredGooseLocale(),
    shouldHideWindowsOnCapture: () => getSettings().hideWindowOnScreenshot,
  });
  void warmUpScreenshotCapture();
  // Let the main window paint before mounting hidden overlay renderers.
  setTimeout(() => prewarmScreenshotOverlays(), 1500);

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    // dev-only 的 Origin 补丁（goose serve 对 dev server 的 CORS 检查）。
    // 渲染层窗口用的是 persist:goose 分区，生产构建下不注入。
    const devOrigin = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL).origin;
    session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
      details.requestHeaders['Origin'] = devOrigin;
      callback({ cancel: false, requestHeaders: details.requestHeaders });
    });
  }

  if (settings.showMenuBarIcon) {
    createTray();
  }

  if (process.platform === 'darwin' && !settings.showDockIcon && settings.showMenuBarIcon) {
    app.dock?.hide();
  }

  const { dirPath } = parseArgs();

  if (!openUrlHandledLaunch) {
    await createNewWindow(app, dirPath);
  } else {
    log.info('[Main] Skipping window creation in appMain - open-url already handled launch');
  }

  // Setup auto-updater AFTER window is created and displayed (with delay to avoid blocking)
  setTimeout(() => {
    if (shouldSetupUpdater()) {
      log.info('Setting up auto-updater after window creation...');
      try {
        const settings = getSettings();
        if (settings.disableAutoDownload) {
          setAutoDownloadDisabled(true);
        }
        setUpdaterLocale(getConfiguredGooseLocale());
        setupAutoUpdater();
      } catch (error) {
        log.error('Error setting up auto-updater:', error);
      }
    }
  }, 2000);

  if (process.platform === 'darwin') {
    const dockMenu = Menu.buildFromTemplate([
      {
        label: menuT('New Window'),
        click: () => {
          createNewWindow(app);
        },
      },
    ]);
    app.dock?.setMenu(dockMenu);
  }

  const menu = Menu.getApplicationMenu();

  const shortcuts = getKeyboardShortcuts(settings);

  const appMenu = menu?.items.find((item) => item.label === 'Crane');
  if (appMenu?.submenu) {
    appMenu.submenu.insert(1, new MenuItem({ type: 'separator' }));
    if (shortcuts.settings) {
      // getKeyboardShortcuts 已过滤非法 accelerator，这里再兜一层 try/catch，
      // 避免菜单构建失败导致整个应用启动中断。
      try {
        appMenu.submenu.insert(
          1,
          new MenuItem({
            label: menuT('Settings'),
            accelerator: shortcuts.settings,
            click() {
              const focusedWindow = BrowserWindow.getFocusedWindow();
              if (focusedWindow) focusedWindow.webContents.send('set-view', 'settings');
            },
          })
        );
      } catch (error) {
        log.error('Failed to add Settings menu item:', error);
      }
    }
    appMenu.submenu.insert(1, new MenuItem({ type: 'separator' }));
  }

  const editMenu = menu?.items.find((item) => item.label === 'Edit');
  if (editMenu?.submenu) {
    const selectAllIndex = editMenu.submenu.items.findIndex((item) => item.label === 'Select All');

    const findSubmenu = Menu.buildFromTemplate([
      {
        label: menuT('Find…'),
        accelerator: shortcuts.find || undefined,
        click() {
          const focusedWindow = BrowserWindow.getFocusedWindow();
          if (focusedWindow) focusedWindow.webContents.send('find-command');
        },
      },
      {
        label: menuT('Find Next'),
        accelerator: shortcuts.findNext || undefined,
        click() {
          const focusedWindow = BrowserWindow.getFocusedWindow();
          if (focusedWindow) focusedWindow.webContents.send('find-next');
        },
      },
      {
        label: menuT('Find Previous'),
        accelerator: shortcuts.findPrevious || undefined,
        click() {
          const focusedWindow = BrowserWindow.getFocusedWindow();
          if (focusedWindow) focusedWindow.webContents.send('find-previous');
        },
      },
      {
        label: menuT('Use Selection for Find'),
        accelerator: process.platform === 'darwin' ? 'Command+E' : undefined,
        click() {
          const focusedWindow = BrowserWindow.getFocusedWindow();
          if (focusedWindow) focusedWindow.webContents.send('use-selection-find');
        },
        visible: process.platform === 'darwin', // Only show on Mac
      },
    ]);

    editMenu.submenu.insert(
      selectAllIndex + 1,
      new MenuItem({
        label: menuT('Find'),
        submenu: findSubmenu,
      })
    );
  }

  const fileMenu = menu?.items.find((item) => item.label === 'File');

  if (fileMenu?.submenu) {
    // Use a counter to track the actual insertion index
    let menuIndex = 0;

    if (shortcuts.newChat) {
      fileMenu.submenu.insert(
        menuIndex++,
        new MenuItem({
          label: menuT('New Chat'),
          accelerator: shortcuts.newChat,
          click() {
            const focusedWindow = BrowserWindow.getFocusedWindow();
            if (focusedWindow) focusedWindow.webContents.send('new-chat');
          },
        })
      );
    }

    if (shortcuts.newChatWindow) {
      fileMenu.submenu.insert(
        menuIndex++,
        new MenuItem({
          label: menuT('New Chat Window'),
          accelerator: shortcuts.newChatWindow,
          click() {
            ipcMain.emit('create-chat-window');
          },
        })
      );
    }

    if (shortcuts.openDirectory) {
      fileMenu.submenu.insert(
        menuIndex++,
        new MenuItem({
          label: menuT('Open Directory...'),
          accelerator: shortcuts.openDirectory,
          click: () => openDirectoryDialog(),
        })
      );
    }

    const recentFilesSubmenu = buildRecentFilesMenu();
    if (recentFilesSubmenu.length > 0) {
      fileMenu.submenu.insert(
        menuIndex++,
        new MenuItem({
          label: menuT('Recent Directories'),
          submenu: recentFilesSubmenu,
        })
      );
    }

    fileMenu.submenu.insert(menuIndex, new MenuItem({ type: 'separator' }));

    if (shortcuts.focusWindow) {
      fileMenu.submenu.append(
        new MenuItem({
          label: menuT('Focus Crane Window'),
          accelerator: shortcuts.focusWindow,
          click() {
            focusWindow();
          },
        })
      );
    }

    if (shortcuts.quickLauncher) {
      fileMenu.submenu.append(
        new MenuItem({
          label: menuT('Quick Launcher'),
          accelerator: shortcuts.quickLauncher,
          click() {
            createLauncher();
          },
        })
      );
    }

    if (shortcuts.screenshot) {
      try {
        fileMenu.submenu.append(
          new MenuItem({
            label: menuT('Screenshot'),
            accelerator: shortcuts.screenshot,
            click() {
              void startScreenshotCapture();
            },
          })
        );
      } catch (error) {
        log.error('Failed to add Screenshot menu item:', error);
      }
    }
  }

  if (menu) {
    let windowMenu = menu.items.find((item) => item.label === 'Window');

    if (!windowMenu) {
      windowMenu = new MenuItem({
        label: menuT('Window'),
        submenu: Menu.buildFromTemplate([]),
      });

      const helpMenuIndex = menu.items.findIndex((item) => item.label === 'Help');
      if (helpMenuIndex >= 0) {
        menu.items.splice(helpMenuIndex, 0, windowMenu);
      } else {
        menu.items.push(windowMenu);
      }
    }

    if (windowMenu.submenu) {
      if (shortcuts.alwaysOnTop) {
        windowMenu.submenu.append(
          new MenuItem({
            label: menuT('Always on Top'),
            type: 'checkbox',
            accelerator: shortcuts.alwaysOnTop,
            click(menuItem) {
              const focusedWindow = BrowserWindow.getFocusedWindow();
              if (focusedWindow) {
                const isAlwaysOnTop = menuItem.checked;

                if (process.platform === 'darwin') {
                  focusedWindow.setAlwaysOnTop(isAlwaysOnTop, 'floating');
                } else {
                  focusedWindow.setAlwaysOnTop(isAlwaysOnTop);
                }

                console.log(
                  `[Main] Set always-on-top to ${isAlwaysOnTop} for window ${focusedWindow.id}`
                );
              }
            },
          })
        );
      }
    }

    const viewMenu = menu.items.find((item) => item.label === 'View');
    if (viewMenu?.submenu && shortcuts.toggleNavigation) {
      viewMenu.submenu.append(new MenuItem({ type: 'separator' }));
      viewMenu.submenu.append(
        new MenuItem({
          label: menuT('Toggle Navigation'),
          accelerator: shortcuts.toggleNavigation,
          click() {
            const focusedWindow = BrowserWindow.getFocusedWindow();
            if (focusedWindow) {
              focusedWindow.webContents.send('toggle-navigation');
            }
          },
        })
      );
    }
  }

  // on macOS, the topbar is hidden
  if (menu && process.platform !== 'darwin') {
    let helpMenu = menu.items.find((item) => item.label === 'Help');

    // If Help menu doesn't exist, create it and add it to the menu
    if (!helpMenu) {
      helpMenu = new MenuItem({
        label: menuT('Help'),
        submenu: Menu.buildFromTemplate([]), // Start with an empty submenu
      });
      // Find a reasonable place to insert the Help menu, usually near the end
      const insertIndex = menu.items.length > 0 ? menu.items.length - 1 : 0;
      menu.items.splice(insertIndex, 0, helpMenu);
    }

    // Ensure the Help menu has a submenu before appending
    if (helpMenu.submenu) {
      // Add a separator before the About item if the submenu is not empty
      if (helpMenu.submenu.items.length > 0) {
        helpMenu.submenu.append(new MenuItem({ type: 'separator' }));
      }

      // Minimal P0 diagnostics: state, device, peers and last error only.
      helpMenu.submenu.append(
        new MenuItem({
          label: menuT('Remote Host Status'),
          click: () => {
            void showRemoteHostStatusDialog();
          },
        })
      );

      // Create the About Crane menu item with a submenu
      const aboutGooseMenuItem = new MenuItem({
        label: menuT('About Crane'),
        submenu: Menu.buildFromTemplate([]), // Start with an empty submenu for About
      });

      // Add the Version menu item (display only) to the About Crane submenu
      if (aboutGooseMenuItem.submenu) {
        aboutGooseMenuItem.submenu.append(
          new MenuItem({
            label: `Version ${version || app.getVersion()}`,
            enabled: false,
          })
        );
      }

      helpMenu.submenu.append(aboutGooseMenuItem);
    }
  }

  if (menu) {
    // Translate labels (including Electron's default top-level entries
    // File/Edit/View/Window/Help and submenu items populated by roles) before
    // installing the menu. Called last so the lookups above that match on the
    // English labels still succeed.
    translateMenuLabels(menu.items);
    Menu.setApplicationMenu(menu);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createNewWindow(app);
    }
  });

  ipcMain.on('create-chat-window', (event, options = {}) => {
    const { query, dir, resumeSessionId, viewType, recipeId } = options;

    let resolvedDir = dir;
    if (!resolvedDir?.trim()) {
      const recentDirs = loadRecentDirs();
      resolvedDir = recentDirs.length > 0 ? recentDirs[0] : undefined;
    }

    const isFromLauncher = query && !resumeSessionId && !viewType && !recipeId;

    if (isFromLauncher) {
      const senderWindow = BrowserWindow.fromWebContents(event.sender);
      const launcherWindowId = senderWindow?.id;
      const allWindows = BrowserWindow.getAllWindows();

      const existingWindows = allWindows.filter(
        (win) => !win.isDestroyed() && win.id !== launcherWindowId && !isScreenshotWindow(win)
      );

      if (existingWindows.length > 0) {
        const targetWindow = existingWindows[0];
        targetWindow.show();
        targetWindow.focus();
        targetWindow.webContents.send('set-initial-message', query);
        return;
      }
    }

    createChat(app, {
      initialMessage: query,
      dir: resolvedDir,
      resumeSessionId,
      viewType,
      recipeId,
    });
  });

  ipcMain.on('close-window', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window && !window.isDestroyed()) {
      window.close();
    }
  });

  ipcMain.on('notify', (event, data) => {
    try {
      // Validate notification data
      if (!data || typeof data !== 'object') {
        console.error('Invalid notification data');
        return;
      }

      // Validate title and body
      if (typeof data.title !== 'string' || typeof data.body !== 'string') {
        console.error('Invalid notification title or body');
        return;
      }

      // Limit the length of title and body
      const MAX_LENGTH = 1000;
      if (data.title.length > MAX_LENGTH || data.body.length > MAX_LENGTH) {
        console.error('Notification title or body too long');
        return;
      }

      // Remove any HTML tags for security
      const sanitizeText = (text: string) => text.replace(/<[^>]*>/g, '');

      const notification = new Notification({
        title: sanitizeText(data.title),
        body: sanitizeText(data.body),
      });

      // Add click handler to focus the window
      notification.on('click', () => {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (window) {
          if (window.isMinimized()) {
            window.restore();
          }
          window.show();
          window.focus();
        }
      });

      notification.show();
    } catch (error) {
      console.error('Error showing notification:', error);
    }
  });

  ipcMain.on('logInfo', (_event, info) => {
    try {
      // Validate log info
      if (info === undefined || info === null) {
        console.error('Invalid log info: undefined or null');
        return;
      }

      // Convert to string if not already
      const logMessage = String(info);

      // Limit log message length
      const MAX_LENGTH = 10000; // 10KB limit
      if (logMessage.length > MAX_LENGTH) {
        console.error('Log message too long');
        return;
      }

      // Log the sanitized message
      log.info('from renderer:', logMessage);
    } catch (error) {
      console.error('Error logging info:', error);
    }
  });

  ipcMain.on('broadcast-theme-change', (event, themeData) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    const allWindows = BrowserWindow.getAllWindows();

    allWindows.forEach((window) => {
      if (window.id !== senderWindow?.id) {
        window.webContents.send('theme-changed', themeData);
      }
    });
  });

  ipcMain.on('reload-app', (event) => {
    // Get the window that sent the event
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window) {
      window.reload();
    }
  });

  // Handle app restart
  ipcMain.on('restart-app', () => {
    app.relaunch();
    app.exit(0);
  });

  // Handler for getting app version
  ipcMain.on('get-app-version', (event) => {
    event.returnValue = app.getVersion();
  });

  ipcMain.on('get-app-locale', (event) => {
    event.returnValue = getConfiguredGooseLocale();
  });

  ipcMain.handle('open-directory-in-explorer', async (event, directoryPath: string) => {
    requireRegularRendererWindow(event);
    if (typeof directoryPath !== 'string' || directoryPath.length === 0) {
      return false;
    }
    try {
      // openPath 对文件走 ShellExecute（.exe/.bat 等会被直接执行），这里只
      // 放行确认存在的目录。
      const stat = await fs.stat(directoryPath);
      if (!stat.isDirectory()) {
        console.error('open-directory-in-explorer target is not a directory:', directoryPath);
        return false;
      }
      return !!(await shell.openPath(directoryPath));
    } catch (error) {
      console.error('Error opening directory in explorer:', error);
      return false;
    }
  });

  ipcMain.handle('launch-app', async (event, gooseApp: GooseApp) => {
    try {
      if (isRetiredGooseChatApp(gooseApp)) {
        throw new Error('This built-in Chat app is no longer supported.');
      }

      const launchingWindow = BrowserWindow.fromWebContents(event.sender);
      if (!launchingWindow) {
        throw new Error('Could not find launching window');
      }

      const launchingWindowId = launchingWindow.id;
      const launchingGooseServeLease = gooseServeLeases.get(launchingWindowId);
      if (!launchingGooseServeLease) {
        throw new Error('No backend lease found for launching window');
      }

      const launchingWorkingDir = await launchingWindow.webContents
        .executeJavaScript(`window.appConfig ? window.appConfig.get('GOOSE_WORKING_DIR') : null`)
        .catch((error) => {
          console.warn('Failed to get working directory from launching window:', error);
          return undefined;
        });
      const workingDir = resolveWorkingDir(
        typeof launchingWorkingDir === 'string' ? launchingWorkingDir : undefined,
        undefined,
        app.getPath('home')
      );
      const appWindow = new BrowserWindow({
        title: formatAppName(gooseApp.name),
        width: gooseApp.width ?? 800,
        height: gooseApp.height ?? 600,
        resizable: gooseApp.resizable ?? true,
        useContentSize: true,
        // 无边框：应用面板由渲染层自绘标题栏（应用名 + 窗口控制），
        // 避免原生标题栏 + 项目 TitleBar 造成双标题栏。
        frame: false,
        icon: windowIconPath,
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          nodeIntegration: false,
          contextIsolation: true,
          webSecurity: true,
          additionalArguments: [
            JSON.stringify({
              ...appConfig,
              GOOSE_LOCALE: getConfiguredGooseLocale(),
              GOOSE_WORKING_DIR: workingDir,
              GOOSE_VERSION: version,
            }),
          ],
          partition: 'persist:goose',
        },
      });

      gooseServeLeases.attachWindow(appWindow.id, launchingGooseServeLease);
      hardenWindowNavigation(appWindow);

      appWindows.set(gooseApp.name, appWindow);
      await desktopFileAccess.bindWindow(appWindow.id, workingDir);

      appWindow.on('closed', () => {
        void gooseServeLeases.releaseWindow(appWindow.id);
        appWindows.delete(gooseApp.name);
        desktopFileAccess.unbindWindow(appWindow.id);
        explicitlyGrantedPaths.delete(appWindow.id);
      });

      const extensionName = gooseApp.mcpServers?.[0] ?? '';

      const url = getAppUrl();

      const searchParams = new URLSearchParams();
      searchParams.set('resourceUri', gooseApp.uri);
      searchParams.set('extensionName', extensionName);
      searchParams.set('appName', gooseApp.name);
      searchParams.set('workingDir', workingDir);

      url.hash = `/standalone-app?${searchParams.toString()}`;
      await appWindow.loadURL(formatUrl(url));
      appWindow.show();
    } catch (error) {
      console.error('Failed to launch app:', error);
      throw error;
    }
  });

  ipcMain.handle('export-app-exe', async (event, options: { name?: string; html?: string }) => {
    try {
      const senderWindow = BrowserWindow.fromWebContents(event.sender);
      if (!senderWindow) throw new Error('Could not find sender window');
      const rawName = typeof options?.name === 'string' ? options.name.trim() : '';
      const html = typeof options?.html === 'string' ? options.html : '';
      if (!html) throw new Error('应用内容为空，无法导出');
      const safeName = (rawName || 'crane-app').replace(/[\\/:*?"<>|]/g, '_') || 'crane-app';

      const result = await dialog.showSaveDialog(senderWindow, {
        title: '导出为独立应用',
        defaultPath: path.join(app.getPath('downloads'), `${safeName}.exe`),
        filters: [{ name: 'Windows 可执行文件', extensions: ['exe'] }],
      });
      if (result.canceled || !result.filePath) return { canceled: true };

      const hostBinDir = app.isPackaged
        ? path.join(process.resourcesPath, 'bin')
        : path.join(app.getAppPath(), 'src', 'bin');
      const templatePath = path.join(hostBinDir, 'crane-app-host.exe');
      const packerPath = path.join(hostBinDir, 'crane-app-pack.exe');
      const iconPath = app.isPackaged
        ? path.join(process.resourcesPath, 'images', 'icon.ico')
        : path.join(app.getAppPath(), 'src', 'images', 'icon.ico');
      if (!fsSync.existsSync(templatePath)) throw new Error(`找不到独立运行模板：${templatePath}`);
      if (!fsSync.existsSync(packerPath)) throw new Error(`找不到应用打包器：${packerPath}`);

      const tmpDir = path.join(os.tmpdir(), `crane-app-export-${process.pid}-${Date.now()}`);
      fsSync.mkdirSync(tmpDir, { recursive: true });
      const htmlPath = path.join(tmpDir, `${safeName}.html`);
      fsSync.writeFileSync(htmlPath, html, 'utf8');
      try {
        const spawnArgs = [
          htmlPath,
          '--out',
          result.filePath,
          '--template',
          templatePath,
          '--name',
          safeName,
          ...(fsSync.existsSync(iconPath) ? ['--icon', iconPath] : []),
        ];
        const outcome = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
          (resolve, reject) => {
            const child = spawn(packerPath, spawnArgs, { windowsHide: true });
            let stdout = '';
            let stderr = '';
            child.stdout?.on('data', (chunk: Buffer | string) => {
              stdout += chunk.toString();
            });
            child.stderr?.on('data', (chunk: Buffer | string) => {
              stderr += chunk.toString();
            });
            const timer = setTimeout(() => {
              try {
                child.kill();
              } catch {
                /* ignore */
              }
              reject(new Error('导出超时（120 秒）'));
            }, 120_000);
            child.on('error', (err) => {
              clearTimeout(timer);
              reject(err);
            });
            child.on('close', (code) => {
              clearTimeout(timer);
              resolve({ code, stdout, stderr });
            });
          }
        );
        if (outcome.code !== 0) {
          throw new Error(
            outcome.stderr.trim() || outcome.stdout.trim() || `打包器退出码 ${outcome.code}`
          );
        }
        return { canceled: false, filePath: result.filePath };
      } finally {
        fsSync.rmSync(tmpDir, { recursive: true, force: true });
      }
    } catch (error) {
      return { canceled: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('refresh-app', async (_event, gooseApp: GooseApp) => {
    try {
      const appWindow = appWindows.get(gooseApp.name);
      if (!appWindow || appWindow.isDestroyed()) {
        console.log(`App window for '${gooseApp.name}' not found or destroyed, skipping refresh`);
        return;
      }

      // Bring to front first
      if (appWindow.isMinimized()) {
        appWindow.restore();
      }
      appWindow.show();
      appWindow.focus();

      // Then reload
      await appWindow.webContents.reload();
    } catch (error) {
      console.error('Failed to refresh app:', error);
      throw error;
    }
  });

  ipcMain.handle('close-app', async (_event, appName: string) => {
    try {
      const appWindow = appWindows.get(appName);
      if (!appWindow || appWindow.isDestroyed()) {
        console.log(`App window for '${appName}' not found or destroyed, skipping close`);
        return;
      }

      appWindow.close();
    } catch (error) {
      console.error('Failed to close app:', error);
      throw error;
    }
  });
}

app.whenReady().then(async () => {
  try {
    await appMain();
  } catch (error) {
    const strings = dialogT();
    dialog.showErrorBox(strings.craneErrorTitle, strings.failedToCreateMainWindow(String(error)));
    app.quit();
  }
});

async function getAllowList(): Promise<string[] | null> {
  if (!process.env.GOOSE_ALLOWLIST) {
    return null;
  }

  const yamlContent = await fetchAllowlistContent(process.env.GOOSE_ALLOWLIST);
  return parseAllowlistCommands(yamlContent);
}

app.on('will-quit', async () => {
  void remoteHostRuntime.stop();
  const gooseServeLeaseCount = gooseServeLeases.activeLeaseCount();
  if (gooseServeLeaseCount > 0) {
    log.info(`App quitting, cleaning up ${gooseServeLeaseCount} backend lease(s)`);
    await gooseServeLeases.cleanupAll();
  }

  for (const [windowId, blockerId] of windowPowerSaveBlockers.entries()) {
    try {
      powerSaveBlocker.stop(blockerId);
      console.log(
        `[Main] Stopped power save blocker ${blockerId} for window ${windowId} during app quit`
      );
    } catch (error) {
      console.error(
        `[Main] Failed to stop power save blocker ${blockerId} for window ${windowId}:`,
        error
      );
    }
  }
  windowPowerSaveBlockers.clear();

  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  // Only quit if we're not on macOS or don't have a tray icon
  if (process.platform !== 'darwin' || !tray) {
    app.quit();
  }
});
