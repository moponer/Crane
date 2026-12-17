import { autoUpdater, UpdateInfo } from 'electron-updater';
import {
  BrowserWindow,
  ipcMain,
  nativeImage,
  Tray,
  app,
  Menu,
  MenuItemConstructorOptions,
  Notification,
} from 'electron';
import * as path from 'path';
import log from './logger';
import { isInstallerManaged } from './githubUpdater';
import { loadRecentDirs } from './recentDirs';
import { errorMessage } from './conversionUtils';
import { isScreenshotWindow } from '../screenshot/main';
import { getMainDialogStrings } from '../mainDialogStrings';
import {
  trackUpdateCheckStarted,
  trackUpdateCheckCompleted,
  trackUpdateDownloadStarted,
  trackUpdateDownloadProgress,
  trackUpdateDownloadCompleted,
  trackUpdateInstallInitiated,
} from './analytics';

let updateAvailable = false;
let trayRef: Tray | null = null;

// Store update state
let lastUpdateState: { updateAvailable: boolean; latestVersion?: string } | null = null;

// Track last reported progress to prevent backward jumps
let lastReportedProgress = 0;

// Track if IPC handlers have been registered
let ipcUpdateHandlersRegistered = false;

let autoDownloadDisabled = false;
let updaterLocale = 'zh-CN';

export function setUpdaterLocale(locale: string) {
  updaterLocale = locale;
}

export function setAutoDownloadDisabled(disabled: boolean) {
  autoDownloadDisabled = disabled;
  autoUpdater.autoDownload = !disabled;
  log.info(`Auto-download ${disabled ? 'disabled' : 'enabled'}`);
}

export function getAutoDownloadDisabled(): boolean {
  return autoDownloadDisabled;
}

// Update checks use only our own server feed (generic provider). There is no
// GitHub fallback: releases carry no channel manifest, and a directory swap
// would break the NSIS install. The open-source release page is exposed in the
// settings UI purely as a manual download link when an update fails.
// Register IPC handlers (only once)
export function registerUpdateIpcHandlers() {
  if (ipcUpdateHandlersRegistered) {
    return;
  }

  log.info('Registering update IPC handlers...');
  ipcUpdateHandlersRegistered = true;

  // IPC handlers for renderer process
  ipcMain.handle('check-for-updates', async () => {
    const currentVersion = autoUpdater.currentVersion?.version || app.getVersion();
    const checkStartTime = Date.now();

    try {
      log.info('=== MANUAL UPDATE CHECK INITIATED ===');
      log.info(`Manual check for updates requested at ${new Date().toISOString()}`);
      log.info(`Current version: ${currentVersion}`);
      trackUpdateCheckStarted('manual', currentVersion);

      // Reset state for new update check
      lastReportedProgress = 0; // Reset progress tracking

      // Ensure auto-updater is properly initialized
      if (!autoUpdater.currentVersion) {
        log.error('Auto-updater currentVersion is null/undefined');
        trackUpdateCheckCompleted('error', currentVersion, {
          usingFallback: false,
          errorType: 'auto_updater_not_initialized',
        });
        throw new Error('Auto-updater not initialized. Please restart the application.');
      }

      log.info(
        `About to check for updates with currentVersion: ${JSON.stringify(autoUpdater.currentVersion)}`
      );
      log.info(`Feed URL: ${autoUpdater.getFeedURL()}`);

      const result = await autoUpdater.checkForUpdates();
      const duration = Date.now() - checkStartTime;
      log.info(`=== MANUAL UPDATE CHECK COMPLETED in ${duration}ms ===`);
      log.info('Auto-updater checkForUpdates result:', result);

      return {
        updateInfo: result?.updateInfo,
        error: null,
      };
    } catch (error) {
      const duration = Date.now() - checkStartTime;
      log.error(`=== MANUAL UPDATE CHECK FAILED after ${duration}ms ===`);
      log.error('Error checking for updates:', error);
      log.error('Manual check error details:', {
        message: errorMessage(error, 'Unknown error'),
        stack: error instanceof Error ? error.stack : 'No stack',
        name: error instanceof Error ? error.name : 'Unknown',
        code:
          error instanceof Error && 'code' in error
            ? (error as Error & { code: unknown }).code
            : undefined,
        toString: error?.toString(),
      });

      trackUpdateCheckCompleted('error', currentVersion, {
        usingFallback: false,
        errorType: errorMessage(error, 'unknown'),
      });

      return {
        updateInfo: null,
        error: errorMessage(error, 'Unknown error'),
      };
    }
  });

  ipcMain.handle('download-update', async () => {
    try {
      const version = lastUpdateState?.latestVersion || 'unknown';
      trackUpdateDownloadStarted(version, 'electron-updater');
      await autoUpdater.downloadUpdate();
      return { success: true, error: null };
    } catch (error) {
      log.error('Error downloading update:', error);
      const version = lastUpdateState?.latestVersion || 'unknown';
      trackUpdateDownloadCompleted(false, version, 'electron-updater', errorMessage(error, 'unknown'));
      return {
        success: false,
        error: errorMessage(error, 'Unknown error'),
      };
    }
  });

  ipcMain.handle('install-update', async () => {
    try {
      // Always install through electron-updater (NSIS), driven by our server feed.
      trackUpdateInstallInitiated(
        lastUpdateState?.latestVersion || 'unknown',
        'electron-updater',
        'quit_and_install'
      );
      autoUpdater.quitAndInstall(false, true);
      return { success: true, error: null };
    } catch (error) {
      log.error('Error installing update:', error);
      return {
        success: false,
        error: errorMessage(error, 'Unknown error'),
      };
    }
  });

  ipcMain.handle('get-current-version', () => {
    return autoUpdater.currentVersion.version;
  });

  ipcMain.handle('get-update-state', () => {
    return lastUpdateState;
  });

  ipcMain.handle('get-auto-download-disabled', () => {
    return autoDownloadDisabled;
  });
}

/**
 * Resolve the auto-update feed base from environment overrides. Kept pure so
 * the feed can be verified without booting Electron.
 */
export function resolveUpdateFeedBase(): string {
  const base =
    process.env.CRANE_UPDATE_URL ||
    process.env.CRANE_REMOTE_BASE_URL ||
    'https://hermix.cssso.com';
  return base.replace(/\/+$/, '');
}

// Configure auto-updater
export function setupAutoUpdater() {
  log.info('Setting up auto-updater...');
  log.info(`Current app version: ${app.getVersion()}`);
  log.info(`Platform: ${process.platform}, Arch: ${process.arch}`);
  log.info(`ENABLE_DEV_UPDATES: ${process.env.ENABLE_DEV_UPDATES}`);
  log.info(`App is packaged: ${app.isPackaged}`);
  log.info(`App path: ${app.getAppPath()}`);
  log.info(`Resources path: ${process.resourcesPath}`);

  // The feed lives on our own server, not GitHub: releases there only carry the
  // setup exe, with no channel manifest for electron-updater to resolve. The
  // generic provider reads `<url>/installer.yml` (installer copies) or
  // `<url>/latest.yml` (ZIP copies) from that base. The upstream goose feed must
  // never be used, or users would be upgraded back to goose.
  const feedUrl = resolveUpdateFeedBase();
  const feedConfig = {
    provider: 'generic' as const,
    url: `${feedUrl}/updates`,
    // Installer copies use the installer-specific channel so a ZIP copy's
    // manifest never redirects an installed copy onto a directory swap.
    ...(isInstallerManaged(app.getPath('exe')) ? { channel: 'installer' } : {}),
  };

  log.info('Setting feed URL with config:', feedConfig);
  autoUpdater.setFeedURL(feedConfig);

  // Log the feed URL after setting it
  try {
    const feedUrl = autoUpdater.getFeedURL();
    log.info(`Feed URL set to: ${feedUrl}`);
  } catch (e) {
    log.error('Error getting feed URL:', e);
  }

  // Respect CRANE_DISABLE_AUTO_DOWNLOAD (legacy GOOSE_DISABLE_AUTO_DOWNLOAD) env var
  // (takes precedence over user setting)
  const envDisabled =
    process.env.CRANE_DISABLE_AUTO_DOWNLOAD === '1' ||
    process.env.CRANE_DISABLE_AUTO_DOWNLOAD === 'true' ||
    process.env.GOOSE_DISABLE_AUTO_DOWNLOAD === '1' ||
    process.env.GOOSE_DISABLE_AUTO_DOWNLOAD === 'true';
  if (envDisabled) {
    autoDownloadDisabled = true;
    log.info('Auto-download disabled via CRANE_DISABLE_AUTO_DOWNLOAD environment variable');
  }

  // Configure auto-updater settings
  autoUpdater.autoDownload = !autoDownloadDisabled;
  autoUpdater.autoInstallOnAppQuit = true;

  // Enable updates in development mode for testing
  if (process.env.ENABLE_DEV_UPDATES === 'true') {
    log.info('Enabling dev updates config');
    autoUpdater.forceDevUpdateConfig = true;
  }

  // Additional debugging for release builds
  if (app.isPackaged) {
    log.info('App is packaged - this is a release build');
    // Try to get more info about the updater configuration
    try {
      log.info(`Auto-updater channel: ${autoUpdater.channel}`);
      log.info(`Auto-updater allowPrerelease: ${autoUpdater.allowPrerelease}`);
      log.info(`Auto-updater allowDowngrade: ${autoUpdater.allowDowngrade}`);
    } catch (e) {
      log.error('Error getting auto-updater properties:', e);
    }
  } else {
    log.info('App is not packaged - this is a development build');
  }

  // Set logger
  autoUpdater.logger = log;

  log.info('Auto-updater setup completed');

  // A running app can outlive several releases. Without a periodic check the
  // sidebar badge would only reflect whatever was true at launch, so poll in
  // the background (and when the window regains focus) to surface new versions
  // without the user having to open the settings panel.
  const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
  const FOCUS_CHECK_MIN_GAP_MS = 10 * 60 * 1000;
  let lastCheckAt = 0;

  const checkInBackground = (reason: string) => {
    if (!app.isPackaged && process.env.ENABLE_DEV_UPDATES !== 'true') return;
    // Already known: keep the badge in its "Install" state and skip traffic.
    if (lastUpdateState?.updateAvailable) return;
    const now = Date.now();
    if (now - lastCheckAt < FOCUS_CHECK_MIN_GAP_MS) return;
    lastCheckAt = now;
    log.info(`=== ${reason} UPDATE CHECK ===`);
    void autoUpdater.checkForUpdates().catch((err) => {
      log.warn(`${reason} update check failed:`, err);
    });
  };

  setInterval(() => checkInBackground('PERIODIC'), UPDATE_CHECK_INTERVAL_MS);
  app.on('browser-window-focus', () => checkInBackground('FOCUS'));

  // Check for updates on startup
  setTimeout(() => {
    lastCheckAt = Date.now();
    const currentVersion = autoUpdater.currentVersion?.version || app.getVersion();
    const checkStartTime = Date.now();
    log.info('=== STARTUP UPDATE CHECK INITIATED ===');
    log.info(`Checking for updates on startup at ${new Date().toISOString()}`);
    log.info(`autoUpdater.currentVersion: ${JSON.stringify(autoUpdater.currentVersion)}`);
    log.info(`autoUpdater.getFeedURL(): ${autoUpdater.getFeedURL()}`);
    log.info(
      `Network online status: ${typeof navigator !== 'undefined' ? navigator.onLine : 'unknown'}`
    );

    trackUpdateCheckStarted('startup', currentVersion);

    // Set up a timeout warning for long-running checks
    const timeoutWarning = setTimeout(() => {
      log.warn(
        `Update check still in progress after 30 seconds (started at ${new Date(checkStartTime).toISOString()})`
      );
    }, 30000);

    const timeoutError = setTimeout(() => {
      log.error(
        `Update check appears stuck - no response after 60 seconds (started at ${new Date(checkStartTime).toISOString()})`
      );
    }, 60000);

    autoUpdater
      .checkForUpdates()
      .then((result) => {
        clearTimeout(timeoutWarning);
        clearTimeout(timeoutError);
        const duration = Date.now() - checkStartTime;
        log.info(`=== STARTUP UPDATE CHECK COMPLETED in ${duration}ms ===`);
        log.info('Update check result:', result);
      })
      .catch((err) => {
        clearTimeout(timeoutWarning);
        clearTimeout(timeoutError);
        const duration = Date.now() - checkStartTime;
        log.error(`=== STARTUP UPDATE CHECK FAILED after ${duration}ms ===`);
        log.error('Error checking for updates on startup:', err);
        log.error('Error details:', {
          message: err.message,
          stack: err.stack,
          name: err.name,
          code: 'code' in err ? err.code : undefined,
        });

        trackUpdateCheckCompleted('error', currentVersion, {
          usingFallback: false,
          errorType: err.message,
        });
      });
  }, 5000); // Wait 5 seconds after app starts

  // Handle update events
  autoUpdater.on('checking-for-update', () => {
    log.info('Auto-updater: Checking for update...');
    log.info(`Auto-updater: Feed URL during check: ${autoUpdater.getFeedURL()}`);
    lastReportedProgress = 0; // Reset progress tracking for new check
    sendStatusToWindow('checking-for-update');
  });

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    log.info('Update available:', info);
    const currentVersion = autoUpdater.currentVersion?.version || app.getVersion();
    trackUpdateCheckCompleted('available', currentVersion, {
      latestVersion: info.version,
      usingFallback: false,
    });
    if (!autoDownloadDisabled) {
      trackUpdateDownloadStarted(info.version, 'electron-updater');
    }
    updateAvailable = true;
    lastUpdateState = { updateAvailable: true, latestVersion: info.version };
    updateTrayIcon(true);
    sendStatusToWindow('update-available', info);
  });

  autoUpdater.on('update-not-available', (info: UpdateInfo) => {
    log.info('Update not available:', info);
    const currentVersion = autoUpdater.currentVersion?.version || app.getVersion();
    trackUpdateCheckCompleted('not_available', currentVersion, {
      latestVersion: info.version,
      usingFallback: false,
    });
    updateAvailable = false;
    lastUpdateState = { updateAvailable: false };
    updateTrayIcon(false);
    sendStatusToWindow('update-not-available', info);
  });

  autoUpdater.on('error', (err) => {
    log.error('Error in auto-updater:', err);
    log.error('Auto-updater error details:', {
      message: err.message,
      stack: err.stack,
      name: err.name,
      code: 'code' in err ? err.code : undefined,
      toString: err.toString(),
    });
    sendStatusToWindow('error', err.message);
  });

  autoUpdater.on('download-progress', (progressObj) => {
    const roundedPercent = Math.round(progressObj.percent);

    // Only send progress if it increased (prevents backward jumps)
    if (roundedPercent > lastReportedProgress) {
      lastReportedProgress = roundedPercent;
      trackUpdateDownloadProgress(roundedPercent);

      const log_message = `Download: ${roundedPercent}% (${progressObj.transferred}/${progressObj.total}) @ ${Math.round(progressObj.bytesPerSecond / 1024)} KB/s`;
      log.info(log_message);

      sendStatusToWindow('download-progress', {
        ...progressObj,
        percent: roundedPercent,
      });
    }
  });

  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    log.info('Update downloaded:', info);
    trackUpdateDownloadCompleted(true, info.version, 'electron-updater');
    sendStatusToWindow('update-downloaded', info);

    // Show native notification
    const strings = getMainDialogStrings(updaterLocale);
    const notification = new Notification({
      title: strings.updateReadyTitle,
      body: strings.updateReadyBody(info.version),
    });
    notification.show();

    // Optional: Add click handler to install immediately
    notification.on('click', () => {
      trackUpdateInstallInitiated(info.version, 'electron-updater', 'quit_and_install');
      autoUpdater.quitAndInstall(false, true);
    });
  });
}

interface UpdaterEvent {
  event: string;
  data?: unknown;
}

function sendStatusToWindow(event: string, data?: unknown) {
  const windows = BrowserWindow.getAllWindows();
  windows.forEach((win) => {
    win.webContents.send('updater-event', { event, data } as UpdaterEvent);
  });
}

function updateTrayIcon(hasUpdate: boolean) {
  if (!trayRef) return;

  if (process.env.GOOSE_VERSION) {
    hasUpdate = false;
  }

  const imagesDir = app.isPackaged
    ? path.join(process.resourcesPath, 'images')
    : path.join(process.cwd(), 'src', 'images');

  let iconPath: string;

  if (process.platform === 'darwin') {
    iconPath = path.join(imagesDir, hasUpdate ? 'iconTemplateUpdate.png' : 'iconTemplate.png');
  } else if (process.platform === 'win32') {
    // Windows 托盘图标必须有实底：透明剪影在深色任务栏上几乎看不见。
    iconPath = path.join(imagesDir, hasUpdate ? 'icon-update.ico' : 'icon.ico');
  } else {
    iconPath = path.join(imagesDir, 'icon.png');
  }

  trayRef.setToolTip(hasUpdate ? 'Crane - 有可用更新' : 'Crane');

  const icon = nativeImage.createFromPath(iconPath);
  if (process.platform === 'darwin') {
    // Mark as template for macOS to handle dark/light mode
    icon.setTemplateImage(true);
  }
  trayRef.setImage(icon);

  // Update tray menu when icon changes
  updateTrayMenu(hasUpdate);
}

// Function to open settings and scroll to update section
function openUpdateSettings() {
  const windows = BrowserWindow.getAllWindows();
  if (windows.length > 0) {
    const mainWindow = windows[0];
    mainWindow.show();
    mainWindow.focus();
    // Send message to open settings and scroll to update section
    mainWindow.webContents.send('set-view', 'settings', 'update');
  }
}

// Export function to update tray menu
export function updateTrayMenu(hasUpdate: boolean) {
  if (!trayRef) return;

  const menuItems: MenuItemConstructorOptions[] = [];

  // Add update menu item if update is available
  if (hasUpdate) {
    menuItems.push({
      label: '有可用更新…',
      click: openUpdateSettings,
    });
  }

  menuItems.push(
    {
      label: '截图',
      click: () => {
        ipcMain.emit('screenshot:start');
      },
    },
    { type: 'separator' },
    {
      label: '显示窗口',
      click: async () => {
        const windows = BrowserWindow.getAllWindows().filter((win) => !isScreenshotWindow(win));
        if (windows.length === 0) {
          log.info('No windows are open, creating a new one...');
          // Get recent directories for the new window
          const recentDirs = loadRecentDirs();
          const openDir = recentDirs.length > 0 ? recentDirs[0] : null;

          // Emit event to create new window (handled in main.ts)
          ipcMain.emit('create-chat-window', {}, undefined, openDir);
          return;
        }

        // Show all windows with offset
        const initialOffsetX = 30;
        const initialOffsetY = 30;

        windows.forEach((win: BrowserWindow, index: number) => {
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
      },
    },
    {
      label: '检查更新…',
      click: () => {
        // 只走自有服务器 feed；不弹 GitHub 对话框（已移除）。
        void autoUpdater.checkForUpdates().catch((err) => {
          log.error('Tray update check failed:', err);
          sendStatusToWindow('error', errorMessage(err, 'Unable to check for updates'));
        });
      },
    },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() }
  );

  const contextMenu = Menu.buildFromTemplate(menuItems);
  trayRef.setContextMenu(contextMenu);
}

// Export functions to manage tray reference
export function setTrayRef(tray: Tray) {
  trayRef = tray;
  // Update icon based on current update status
  updateTrayIcon(updateAvailable);
}

export function getUpdateAvailable(): boolean {
  return updateAvailable;
}
