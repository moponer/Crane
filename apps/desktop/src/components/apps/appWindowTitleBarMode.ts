import { createContext, useContext } from 'react';

/**
 * 应用窗口标题栏的两种形态：
 * - host：应用 UI 没有自带标题栏，窗口自绘「应用名 + 窗口控制」标题栏；
 * - app：应用 UI 顶部自带 data-crane-titlebar，窗口只保留 28px 细窗控条。
 */
export type AppWindowTitleBarMode = 'host' | 'app';

export const AppWindowTitleBarModeContext = createContext<{
  mode: AppWindowTitleBarMode;
  setMode: (mode: AppWindowTitleBarMode) => void;
}>({
  mode: 'host',
  setMode: () => undefined,
});

export function useAppWindowTitleBarMode() {
  return useContext(AppWindowTitleBarModeContext);
}

/** 应用 UI 自带标题栏时返回 true（元素带 data-crane-titlebar）。 */
export function appHasOwnTitleBar(html: string | null | undefined): boolean {
  return typeof html === 'string' && /data-crane-titlebar/.test(html);
}
