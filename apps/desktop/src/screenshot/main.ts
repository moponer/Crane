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
import type { Display, SaveDialogOptions } from 'electron';
import type { ScreenshotCompleteRequest, ScreenshotDisplayPayload } from './types';

interface ScreenshotControllerOptions {
  /** Absolute path to the app's preload script. */
  preloadPath: string;
  /** Build the URL (dev server or packaged file URL) for a renderer route. */
  getAppUrl: () => URL;
  /** Base `additionalArguments` payload shared by every window (app config etc.). */
  getBaseAdditionalArguments: () => Record<string, unknown>;
}

let options: ScreenshotControllerOptions | null = null;
let overlays: BrowserWindow[] = [];
let payloadByWindowId = new Map<number, ScreenshotDisplayPayload>();
let captureInFlight = false;

/** True when this window is one of our screenshot overlays. */
export function isScreenshotWindow(window: BrowserWindow): boolean {
  return overlays.some((candidate) => candidate.id === window.id && !candidate.isDestroyed());
}

/** True while the overlay is up; used by callers that need to avoid double-trigger. */
export function isScreenshotActive(): boolean {
  return overlays.some((window) => !window.isDestroyed());
}

export function initScreenshotController(controllerOptions: ScreenshotControllerOptions): void {
  options = controllerOptions;
  registerIpc();
}

function registerIpc(): void {
  ipcMain.handle('screenshot:get-payload', (event) => {
    const windowId = BrowserWindow.fromWebContents(event.sender)?.id;
    if (windowId === undefined) return null;
    return payloadByWindowId.get(windowId) ?? null;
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
        title: 'Save screenshot',
        defaultPath: path.join(app.getPath('pictures'), `Screenshot_${stamp}.png`),
        filters: [{ name: 'PNG image', extensions: ['png'] }],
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
      overlays.find((window) => !window.isDestroyed() && window.getBounds().x === cursorDisplay.bounds.x) ??
      overlays.find((window) => !window.isDestroyed());
    existing?.focus();
    return;
  }
  if (captureInFlight) return;

  if (process.platform === 'darwin') {
    const status = systemPreferences.getMediaAccessStatus('screen');
    if (status === 'denied' || status === 'restricted') {
      const result = await dialog.showMessageBox({
        type: 'warning',
        title: 'Screen Recording Permission',
        message: 'Crane needs screen recording permission to take screenshots.',
        detail: 'Grant the permission in System Settings → Privacy & Security → Screen Recording, then try again.',
        buttons: ['Open System Settings', 'Cancel'],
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
  try {
    const displays = screen.getAllDisplays();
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
          const dataUrl = source.thumbnail.toDataURL();
          return { display, dataUrl } satisfies {
            display: Display;
            dataUrl: string;
          };
        } catch (error) {
          console.error('[Screenshot] failed to capture display', display.id, error);
          return null;
        }
      })
    );

    const usable = captures.filter(
      (capture): capture is { display: Display; dataUrl: string } => capture !== null
    );
    if (usable.length === 0) {
      console.error('[Screenshot] no display could be captured');
      dialog.showErrorBox(
        'Screenshot',
        'No screen could be captured. Check the screen recording permission and try again.'
      );
      return;
    }

    const primaryId = screen.getPrimaryDisplay().id;
    for (const { display, dataUrl } of usable) {
      const window = createOverlayWindow(display, {
        displayId: display.id,
        bounds: display.bounds,
        scaleFactor: display.scaleFactor,
        imageDataUrl: dataUrl,
        isPrimary: display.id === primaryId,
      });
      overlays.push(window);
    }

    // Focus the overlay on the display the user is pointing at.
    const cursor = screen.getCursorScreenPoint();
    const cursorDisplay = screen.getDisplayNearestPoint(cursor);
    const focusedOverlay =
      overlays.find((window) => window.getBounds().x === cursorDisplay.bounds.x) ?? overlays[0];
    focusedOverlay?.focus();
  } finally {
    captureInFlight = false;
  }
}

function createOverlayWindow(
  display: Display,
  payload: ScreenshotDisplayPayload
): BrowserWindow {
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
    backgroundColor: '#000000',
    enableLargerThanScreen: true,
    webPreferences: {
      preload: options.preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      partition: 'persist:goose',
      additionalArguments: [JSON.stringify(options.getBaseAdditionalArguments())],
    },
  });

  payloadByWindowId.set(window.id, payload);

  window.setAlwaysOnTop(true, 'screen-saver');
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  const url = options.getAppUrl();
  url.hash = `/screenshot?displayId=${display.id}`;
  void window.loadURL(url.toString());

  window.once('ready-to-show', () => {
    window.show();
    window.focus();
  });

  window.webContents.on('did-fail-load', (_event, code, description) => {
    console.error('[Screenshot] overlay failed to load', code, description);
    window.destroy();
  });

  window.on('closed', () => {
    payloadByWindowId.delete(window.id);
    overlays = overlays.filter((candidate) => candidate.id !== window.id);
  });

  return window;
}

function closeOverlays(): void {
  const current = overlays;
  overlays = [];
  payloadByWindowId.clear();
  for (const window of current) {
    if (!window.isDestroyed()) window.destroy();
  }
}
