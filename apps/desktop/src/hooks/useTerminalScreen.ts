import { useCallback, useEffect, useState } from 'react';

const TERMINAL_SCREEN_CHANGED = 'terminal-screen-changed';
const LOCAL_EVENT = 'crane:terminal-screen-changed';

/**
 * Whether the frosted-only terminal view is switched on. The preference is
 * stored in app settings and mirrored to every window by the main process, so
 * the composer toggle and the chat view never disagree. The local window event
 * keeps the same window in sync even before the settings broadcast arrives.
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
    const localHandler = (event: Event) => {
      setEnabledState(Boolean((event as CustomEvent<boolean>).detail));
    };
    window.electron?.on(TERMINAL_SCREEN_CHANGED, handler);
    window.addEventListener(LOCAL_EVENT, localHandler);
    return () => {
      cancelled = true;
      window.electron?.off(TERMINAL_SCREEN_CHANGED, handler);
      window.removeEventListener(LOCAL_EVENT, localHandler);
    };
  }, []);

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    window.dispatchEvent(new CustomEvent<boolean>(LOCAL_EVENT, { detail: next }));
    void window.electron?.setSetting('terminalScreenEnabled', next).catch(() => undefined);
  }, []);

  return [enabled, setEnabled] as const;
}
