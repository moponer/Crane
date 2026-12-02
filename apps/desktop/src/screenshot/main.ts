/**
 * Main-process side of the built-in screenshot tool.
 *
 * Flow: capture every display with `desktopCapturer`, freeze each frame into an
 * overlay BrowserWindow positioned on that display, let the renderer pick a
 * region and annotate it, then write the result to the clipboard or disk.
 *
 * We intentionally do not add a native screenshot dependency: `desktopCapturer`
 * plus a frameless always-on-top window is enough on every Electron platform.
 */

import {
  app,
  BrowserWindow,
  ClipboardItem,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  shell,
  systemPreferences,
} from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import type { Display, SaveDialogOptions } from 'electron';
import type {
  ScreenshotCompleteRequest,
  ScreenshotDisplayPayload,
  ScreenshotWindowHit,
} from './types';

interface ScreenshotControllerOptions {
  /** Absolute path to the app's preload script. */
  preloadPath: string;
  /** Build the URL (dev server or packaged file URL) for a renderer route. */
  getAppUrl: () => URL;
  /** Base `additionalArguments` payload shared by every window (app config etc.). */
  getBaseAdditionalArguments: () => Record<string, unknown>;
  /** Current UI locale (BCP 47), for native dialogs. */
  getLocale: () => string;
  /** Hide Crane's own windows before freezing the screen, then restore them. */
  shouldHideWindowsOnCapture?: () => boolean;
}

let options: ScreenshotControllerOptions | null = null;
let overlays: BrowserWindow[] = [];
let overlayByDisplayId = new Map<number, BrowserWindow>();
let payloadByWindowId = new Map<number, ScreenshotDisplayPayload>();
let captureInFlight = false;
let focusOnReadyWindowId: number | null = null;

/** Native dialogs follow the UI language; the rest of the app covers more locales. */
function t(zh: string, en: string): string {
  return (options?.getLocale() ?? 'en').toLowerCase().startsWith('zh') ? zh : en;
}

/** True when this window is one of our screenshot overlays. */
export function isScreenshotWindow(window: BrowserWindow): boolean {
  return overlays.some((candidate) => candidate.id === window.id && !candidate.isDestroyed());
}

/** True while the overlay is up; used by callers that need to avoid double-trigger. */
export function isScreenshotActive(): boolean {
  return overlays.some((window) => !window.isDestroyed() && window.isVisible());
}

export function initScreenshotController(controllerOptions: ScreenshotControllerOptions): void {
  options = controllerOptions;
  registerIpc();
  screen.on('display-added', (_event, display) => {
    if (options && !overlayByDisplayId.has(display.id)) createOverlayWindow(display);
  });
  screen.on('display-removed', (_event, display) => {
    const window = overlayByDisplayId.get(display.id);
    if (window && !window.isDestroyed()) window.destroy();
  });
}

/**
 * Create one hidden overlay per display ahead of time. The renderer bundle and
 * the screenshot route are then already loaded when the hotkey fires; capture
 * only has to send the fresh frame and show the window.
 */
export function prewarmScreenshotOverlays(): void {
  if (!options) return;
  for (const display of screen.getAllDisplays()) {
    if (!overlayByDisplayId.has(display.id)) createOverlayWindow(display);
  }
}

/**
 * Warm the screen capturer once at startup so the first Ctrl+Shift+A does not
 * pay the capturer initialization cost. Skipped on macOS to avoid prompting for
 * screen recording permission before the user asks for a screenshot.
 */
export async function warmUpScreenshotCapture(): Promise<void> {
  // Only Windows is safe to warm up silently: macOS prompts for screen
  // recording permission and Linux portals may show a share dialog.
  if (process.platform !== 'win32') return;
  try {
    await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
      fetchWindowIcons: false,
    });
  } catch (error) {
    console.warn('[Screenshot] warm-up failed', error);
  }
}

function registerIpc(): void {
  ipcMain.handle('screenshot:get-payload', (event) => {
    const windowId = BrowserWindow.fromWebContents(event.sender)?.id;
    if (windowId === undefined) return null;
    return payloadByWindowId.get(windowId) ?? null;
  });

  ipcMain.on('screenshot:ready', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed() || !isScreenshotWindow(window)) return;
    window.show();
    if (focusOnReadyWindowId === window.id) {
      window.focus();
      focusOnReadyWindowId = null;
    }
  });

  ipcMain.handle('screenshot:window-at', async (event, point: { x: number; y: number } | null) => {
    const sender = BrowserWindow.fromWebContents(event.sender);
    if (!sender) return null;
    const payload = payloadByWindowId.get(sender.id);
    if (!payload || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return null;
    }
    const display = screen.getAllDisplays().find((candidate) => candidate.id === payload.displayId);
    if (!display) return null;

    const scale = display.scaleFactor || 1;
    const physicalX = Math.round(display.bounds.x * scale + point.x * scale);
    const physicalY = Math.round(display.bounds.y * scale + point.y * scale);
    const hit = await runWindowAt(physicalX, physicalY);
    if (!hit) return null;

    const localX = hit.left / scale - display.bounds.x;
    const localY = hit.top / scale - display.bounds.y;
    const localRight = hit.right / scale - display.bounds.x;
    const localBottom = hit.bottom / scale - display.bounds.y;
    const x = Math.max(0, localX);
    const y = Math.max(0, localY);
    const right = Math.min(display.bounds.width, localRight);
    const bottom = Math.min(display.bounds.height, localBottom);
    if (right - x < 8 || bottom - y < 8) return null;
    const result: ScreenshotWindowHit = {
      x,
      y,
      width: right - x,
      height: bottom - y,
      title: hit.title,
    };
    return result;
  });

  ipcMain.handle('screenshot:complete', async (event, request: ScreenshotCompleteRequest) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (!senderWindow || !payloadByWindowId.has(senderWindow.id)) {
      return { ok: false, error: 'invalid-sender' };
    }
    if (request?.action !== 'copy' && request?.action !== 'save') {
      return { ok: false, error: 'invalid-action' };
    }
    if (typeof request.imageDataUrl !== 'string' || request.imageDataUrl.length > 64 * 1024 * 1024) {
      return { ok: false, error: 'invalid-image' };
    }
    try {
      const image = nativeImage.createFromDataURL(request.imageDataUrl);
      if (image.isEmpty()) {
        return { ok: false, error: 'empty-image' };
      }

      if (request.action === 'copy') {
        const png = image.toPNG();
        await clipboard.write([
          new ClipboardItem({
            'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }),
          }),
        ]);
        // Let the invoke reply reach the renderer before tearing its window down.
        setImmediate(() => closeOverlays());
        return { ok: true };
      }

      const now = new Date();
      const stamp = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0'),
        '-',
        String(now.getHours()).padStart(2, '0'),
        String(now.getMinutes()).padStart(2, '0'),
        String(now.getSeconds()).padStart(2, '0'),
        String(now.getMilliseconds()).padStart(3, '0'),
      ].join('');
      const parent =
        BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow();
      const saveOptions: SaveDialogOptions = {
        title: t('保存截图', 'Save screenshot'),
        defaultPath: path.join(app.getPath('pictures'), `Screenshot_${stamp}.png`),
        filters: [{ name: t('PNG 图片', 'PNG image'), extensions: ['png'] }],
      };
      const result = parent
        ? await dialog.showSaveDialog(parent, saveOptions)
        : await dialog.showSaveDialog(saveOptions);
      if (result.canceled || !result.filePath) {
        return { ok: false, error: 'canceled' };
      }
      await fs.mkdir(path.dirname(result.filePath), { recursive: true });
      await fs.writeFile(result.filePath, image.toPNG());
      setImmediate(() => closeOverlays());
      return { ok: true, filePath: result.filePath };
    } catch (error) {
      console.error('[Screenshot] failed to finish capture', error);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.on('screenshot:cancel', () => {
    closeOverlays();
  });

  ipcMain.on('screenshot:start', () => {
    void startScreenshotCapture();
  });
}

/**
 * Capture the screen(s) and open one overlay per display.
 * Safe to call repeatedly: an active capture is focused instead of duplicated.
 */
export async function startScreenshotCapture(): Promise<void> {
  if (!options) {
    console.warn('[Screenshot] controller not initialized');
    return;
  }
  if (isScreenshotActive()) {
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const existing =
      overlays.find(
        (window) =>
          !window.isDestroyed() &&
          window.isVisible() &&
          window.getBounds().x === cursorDisplay.bounds.x
      ) ?? overlays.find((window) => !window.isDestroyed() && window.isVisible());
    existing?.focus();
    return;
  }
  if (captureInFlight) return;

  if (process.platform === 'darwin') {
    const status = systemPreferences.getMediaAccessStatus('screen');
    if (status === 'denied' || status === 'restricted') {
      const result = await dialog.showMessageBox({
        type: 'warning',
        title: t('屏幕录制权限', 'Screen Recording Permission'),
        message: t(
          'Crane 需要屏幕录制权限才能截图。',
          'Crane needs screen recording permission to take screenshots.'
        ),
        detail: t(
          '请在系统设置 → 隐私与安全性 → 屏幕录制中授权，然后重试。',
          'Grant the permission in System Settings → Privacy & Security → Screen Recording, then try again.'
        ),
        buttons: [t('打开系统设置', 'Open System Settings'), t('取消', 'Cancel')],
        defaultId: 0,
        cancelId: 1,
      });
      if (result.response === 0) {
        await shell.openExternal(
          'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
        );
      }
      return;
    }
  }

  captureInFlight = true;
  const hiddenWindows: BrowserWindow[] = [];
  try {
    if (options.shouldHideWindowsOnCapture?.()) {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed() || !window.isVisible() || isScreenshotWindow(window)) continue;
        window.hide();
        hiddenWindows.push(window);
      }
      if (hiddenWindows.length > 0) {
        // Let the compositor paint the desktop without our windows before capture.
        await new Promise((resolve) => setTimeout(resolve, 180));
      }
    }

    const displays = screen.getAllDisplays();
    const primaryId = screen.getPrimaryDisplay().id;
    const cursorPoint = screen.getCursorScreenPoint();
    const cursorDisplay = screen.getDisplayNearestPoint(cursorPoint);
    const captures = await Promise.all(
      displays.map(async (display) => {
        const thumbnailSize = {
          width: Math.max(1, Math.round(display.bounds.width * display.scaleFactor)),
          height: Math.max(1, Math.round(display.bounds.height * display.scaleFactor)),
        };
        try {
          const sources = await desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize,
            fetchWindowIcons: false,
          });
          const source =
            sources.find((candidate) => candidate.display_id === String(display.id)) ??
            (displays.length === 1 ? sources[0] : undefined);
          if (!source || source.thumbnail.isEmpty()) return null;
          const payload: ScreenshotDisplayPayload = {
            displayId: display.id,
            bounds: display.bounds,
            scaleFactor: display.scaleFactor,
            imageDataUrl: source.thumbnail.toDataURL(),
            cursor: cursorPoint,
            isPrimary: display.id === primaryId,
          };
          // Prewarmed overlays are already loaded; just hand them the new frame
          // and let the renderer show the window once the image is painted.
          const window = overlayByDisplayId.get(display.id) ?? createOverlayWindow(display);
          payloadByWindowId.set(window.id, payload);
          if (display.id === cursorDisplay.id) {
            focusOnReadyWindowId = window.id;
          }
          const send = () => {
            if (!window.isDestroyed()) {
              window.webContents.send('screenshot:payload', payload);
            }
          };
          if (window.webContents.isLoadingMainFrame()) {
            window.webContents.once('did-finish-load', send);
          } else {
            send();
          }
          // Never leave the user with an invisible capture if the renderer fails.
          setTimeout(() => {
            if (!window.isDestroyed() && !window.isVisible()) window.show();
          }, 2000);
          return window;
        } catch (error) {
          console.error('[Screenshot] failed to capture display', display.id, error);
          return null;
        }
      })
    );

    const usable = captures.filter((window): window is BrowserWindow => window !== null);
    if (usable.length === 0) {
      console.error('[Screenshot] no display could be captured');
      dialog.showErrorBox(
        'Screenshot',
        'No screen could be captured. Check the screen recording permission and try again.'
      );
      return;
    }
  } finally {
    for (const window of hiddenWindows) {
      if (!window.isDestroyed()) window.showInactive();
    }
    captureInFlight = false;
  }
}

function createOverlayWindow(display: Display): BrowserWindow {
  if (!options) throw new Error('screenshot controller not initialized');

  const window = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    show: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    transparent: true,
    enableLargerThanScreen: true,
    webPreferences: {
      preload: options.preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      partition: 'persist:goose',
      backgroundThrottling: false,
      additionalArguments: [JSON.stringify(options.getBaseAdditionalArguments())],
    },
  });

  overlays.push(window);
  overlayByDisplayId.set(display.id, window);

  window.setAlwaysOnTop(true, 'screen-saver');
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  const url = options.getAppUrl();
  url.hash = `/screenshot?displayId=${display.id}`;
  void window.loadURL(url.toString());

  window.webContents.on('did-fail-load', (_event, code, description) => {
    console.error('[Screenshot] overlay failed to load', code, description);
    window.destroy();
  });

  window.on('closed', () => {
    payloadByWindowId.delete(window.id);
    overlays = overlays.filter((candidate) => candidate.id !== window.id);
    if (overlayByDisplayId.get(display.id) === window) {
      overlayByDisplayId.delete(display.id);
    }
  });

  return window;
}

function closeOverlays(): void {
  payloadByWindowId.clear();
  focusOnReadyWindowId = null;
  for (const window of overlays) {
    if (window.isDestroyed()) continue;
    window.webContents.send('screenshot:payload', null);
    window.hide();
  }
}

interface WindowAtResult {
  left: number;
  top: number;
  right: number;
  bottom: number;
  title: string;
}

let windowAtScript: string | null | undefined;

async function resolveWindowAtScript(): Promise<string | null> {
  if (windowAtScript !== undefined) return windowAtScript;
  // 打包态只信任 resourcesPath 下的资源目录；process.cwd()（安装器/快捷方式
  // 启动时通常是系统目录）与源码布局候选仅用于非打包（开发）环境。
  const candidates = app.isPackaged
    ? [
        process.resourcesPath
          ? path.join(process.resourcesPath, 'bin', 'screenshot-window-at.ps1')
          : '',
      ].filter(Boolean)
    : [
        process.resourcesPath
          ? path.join(process.resourcesPath, 'bin', 'screenshot-window-at.ps1')
          : '',
        path.join(app.getAppPath(), 'src', 'bin', 'screenshot-window-at.ps1'),
        path.join(process.cwd(), 'src', 'bin', 'screenshot-window-at.ps1'),
        path.join(__dirname, '..', 'bin', 'screenshot-window-at.ps1'),
      ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      windowAtScript = candidate;
      return candidate;
    } catch {
      // try the next location
    }
  }
  windowAtScript = null;
  return null;
}

/** Ask the Windows helper which top-level window sits under a physical point. */
async function runWindowAt(x: number, y: number): Promise<WindowAtResult | null> {
  if (process.platform !== 'win32') return null;
  const script = await resolveWindowAtScript();
  if (!script) return null;
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        '-X',
        String(x),
        '-Y',
        String(y),
        '-OwnerPid',
        String(process.pid),
      ],
      { windowsHide: true, timeout: 3000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error || !stdout.trim()) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim()) as Partial<WindowAtResult>;
          if (
            typeof parsed.left !== 'number' ||
            typeof parsed.top !== 'number' ||
            typeof parsed.right !== 'number' ||
            typeof parsed.bottom !== 'number'
          ) {
            resolve(null);
            return;
          }
          resolve({
            left: parsed.left,
            top: parsed.top,
            right: parsed.right,
            bottom: parsed.bottom,
            title: typeof parsed.title === 'string' ? parsed.title : '',
          });
        } catch {
          resolve(null);
        }
      }
    );
  });
}
