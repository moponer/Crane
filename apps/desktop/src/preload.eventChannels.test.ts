import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('preload generic event channel allowlist', () => {
  let exposed: Record<string, unknown>;
  let ipcRenderer: {
    emit: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.resetModules();
    exposed = {};
    ipcRenderer = {
      emit: vi.fn(),
      off: vi.fn(),
      on: vi.fn(),
    };
    vi.doMock('electron', () => ({
      default: {},
      contextBridge: {
        exposeInMainWorld: (name: string, api: unknown) => {
          exposed[name] = api;
        },
      },
      ipcRenderer: {
        ...ipcRenderer,
        invoke: vi.fn(),
        removeListener: vi.fn(),
        send: vi.fn(),
        sendSync: vi.fn(),
      },
      webUtils: { getPathForFile: vi.fn() },
    }));
  });

  const loadElectron = async () => {
    await import('./preload');
    return exposed.electron as {
      on: (channel: string, cb: unknown) => void;
      off: (channel: string, cb: unknown) => void;
      emit: (channel: string, ...args: unknown[]) => void;
    };
  };

  const allowedChannels = [
    'system-resume',
    'fatal-error',
    'set-view',
    'new-chat',
    'focus-input',
    'set-initial-message',
    'theme-changed',
    'add-extension',
    'find-command',
    'find-next',
    'find-previous',
    'use-selection-find',
    'mouse-back-button-clicked',
    'toggle-navigation',
    'fullscreen-change',
  ];

  it.each(allowedChannels)('allows whitelisted channel %s on on/off/emit', async (channel) => {
    const electron = await loadElectron();
    const listener = vi.fn();
    electron.on(channel, listener);
    electron.off(channel, listener);
    electron.emit(channel, 'payload');

    expect(ipcRenderer.on).toHaveBeenCalledWith(channel, listener);
    expect(ipcRenderer.off).toHaveBeenCalledWith(channel, listener);
    expect(ipcRenderer.emit).toHaveBeenCalledWith(channel, 'payload');
  });

  it('rejects non-whitelisted channels on on/off/emit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const electron = await loadElectron();
    const listener = vi.fn();

    electron.on('window-controls:close', listener);
    electron.off('window-controls:close', listener);
    electron.emit('screenshot:cancel');

    expect(ipcRenderer.on).not.toHaveBeenCalled();
    expect(ipcRenderer.off).not.toHaveBeenCalled();
    expect(ipcRenderer.emit).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });

  it('matches channel names case-sensitively', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const electron = await loadElectron();
    const listener = vi.fn();

    electron.on('Find-Command', listener);
    electron.off('FIND-NEXT', listener);
    electron.emit('NEW-CHAT');

    expect(ipcRenderer.on).not.toHaveBeenCalled();
    expect(ipcRenderer.off).not.toHaveBeenCalled();
    expect(ipcRenderer.emit).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
