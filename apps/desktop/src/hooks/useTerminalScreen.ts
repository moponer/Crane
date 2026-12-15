import { useCallback, useEffect, useState } from 'react';

const TERMINAL_SCREEN_CHANGED = 'terminal-screen-changed';

/**
 * Whether the frosted-only terminal view is switched on. The preference is
 * stored in app settings and mirrored to every window by the main process, so
 * the composer toggle and the chat view never disagree.
 */
export function useTerminalScreenEnabled(): readonly [boolean, (next: boolean) => void] {
  const [enabled, setEnabledState] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void window.electron?.getSetting('terminalScreenEnabled')
      .then((value) => {
        if (!cancelled) setEnabledState(Boolean(value));
      })
      .catch(() => undefined);

    const handler = (_event: unknown, ...args: unknown[]) => {
      setEnabledState(Boolean(args[0]));
    };
    window.electron?.on(TERMINAL_SCREEN_CHANGED, handler);
    return () => {
      cancelled = true;
      window.electron?.off(TERMINAL_SCREEN_CHANGED, handler);
    };
  }, []);

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    void window.electron?.setSetting('terminalScreenEnabled', next).catch(() => undefined);
  }, []);

  return [enabled, setEnabled] as const;
}
