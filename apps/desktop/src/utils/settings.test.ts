import { describe, expect, it } from 'vitest';
import {
  defaultKeyboardShortcuts,
  defaultSettings,
  getKeyboardShortcuts,
  isValidElectronAccelerator,
  type Settings,
} from './settings';

describe('isValidElectronAccelerator', () => {
  it('accepts valid accelerators', () => {
    expect(isValidElectronAccelerator('CommandOrControl+Shift+A')).toBe(true);
    expect(isValidElectronAccelerator('Ctrl+Alt+G')).toBe(true);
    expect(isValidElectronAccelerator('CommandOrControl+,')).toBe(true);
    expect(isValidElectronAccelerator('Alt+F4')).toBe(true);
    expect(isValidElectronAccelerator('F5')).toBe(true);
    expect(isValidElectronAccelerator('A')).toBe(true);
    expect(isValidElectronAccelerator('CommandOrControl+Shift+G')).toBe(true);
    expect(isValidElectronAccelerator('Ctrl+Tab')).toBe(true);
  });

  it('rejects invalid accelerators', () => {
    expect(isValidElectronAccelerator('')).toBe(false);
    expect(isValidElectronAccelerator('Foo+Bar')).toBe(false);
    expect(isValidElectronAccelerator('CommandOrControl+')).toBe(false);
    expect(isValidElectronAccelerator('++')).toBe(false);
    expect(isValidElectronAccelerator('NotAKey')).toBe(false);
    // 修饰键不能作为最终键
    expect(isValidElectronAccelerator('CommandOrControl+Shift')).toBe(false);
    expect(isValidElectronAccelerator('Shift')).toBe(false);
    // 多字符未知键名
    expect(isValidElectronAccelerator('Ctrl+Space Bar')).toBe(false);
    expect(isValidElectronAccelerator('Ctrl+ABC')).toBe(false);
  });

  it('rejects non-string values', () => {
    expect(isValidElectronAccelerator(null)).toBe(false);
    expect(isValidElectronAccelerator(undefined)).toBe(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(isValidElectronAccelerator(123 as any)).toBe(false);
  });
});

describe('getKeyboardShortcuts', () => {
  const baseSettings: Settings = {
    ...({} as unknown as Settings),
    keyboardShortcuts: { ...defaultKeyboardShortcuts },
  };

  it('keeps valid persisted shortcuts', () => {
    const settings: Settings = {
      ...baseSettings,
      keyboardShortcuts: {
        ...defaultKeyboardShortcuts,
        screenshot: 'Alt+S',
      },
    };
    expect(getKeyboardShortcuts(settings).screenshot).toBe('Alt+S');
  });

  it('preserves explicit null (disabled shortcut)', () => {
    const settings: Settings = {
      ...baseSettings,
      keyboardShortcuts: {
        ...defaultKeyboardShortcuts,
        screenshot: null,
      },
    };
    expect(getKeyboardShortcuts(settings).screenshot).toBeNull();
  });

  it('falls back to defaults for corrupt persisted values', () => {
    const settings: Settings = {
      ...baseSettings,
      keyboardShortcuts: {
        ...defaultKeyboardShortcuts,
        screenshot: 'garbage accelerator!!',
        focusWindow: 'Not+A+Key',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any,
    };
    const result = getKeyboardShortcuts(settings);
    expect(result.screenshot).toBe(defaultKeyboardShortcuts.screenshot);
    expect(result.focusWindow).toBe(defaultKeyboardShortcuts.focusWindow);
  });

  it('sanitizes the legacy globalShortcut migration branch', () => {
    const settings = {
      ...baseSettings,
      keyboardShortcuts: undefined,
      globalShortcut: 'Ctrl+Alt+G',
    } as unknown as Settings;
    const result = getKeyboardShortcuts(settings);
    expect(result.focusWindow).toBe('Ctrl+Alt+G');
    expect(result.quickLauncher).toBe('Ctrl+Alt+Shift+G');
  });

  it('falls back to default focus shortcut for a corrupt legacy globalShortcut', () => {
    const settings = {
      ...baseSettings,
      keyboardShortcuts: undefined,
      globalShortcut: 'nonsense',
    } as unknown as Settings;
    const result = getKeyboardShortcuts(settings);
    expect(result.focusWindow).toBe(defaultKeyboardShortcuts.focusWindow);
    expect(result.quickLauncher).toBe(defaultKeyboardShortcuts.quickLauncher);
  });
});

describe('defaultSettings', () => {
  it('gives each consumer an independent keyboardShortcuts object', () => {
    // Mutating one consumer's shortcuts must not pollute the shared defaults.
    defaultSettings.keyboardShortcuts.screenshot = 'Ctrl+Alt+S';
    expect(defaultSettings.keyboardShortcuts).not.toBe(defaultKeyboardShortcuts);
    expect(defaultSettings.keyboardShortcuts.screenshot).toBe('Ctrl+Alt+S');
    expect(defaultKeyboardShortcuts.screenshot).toBe('CommandOrControl+Shift+A');
  });
});
