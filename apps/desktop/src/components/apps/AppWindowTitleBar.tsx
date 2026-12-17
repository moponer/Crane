// 应用面板窗口的自绘标题栏（frame:false）。
// 两种形态：
// - host：应用 UI 没有自带标题栏时，由窗口自绘「应用名 + 窗口控制」的标题栏；
// - app：应用 UI 顶部自带 data-crane-titlebar，这里只保留 28px 细窗控条
//   （拖拽 + 窗口控制），避免与应用自己的标题栏重复成两条。

import { useContext } from 'react';
import { useSearchParams } from 'react-router';
import { AppWindow, Minus, Square, X } from 'lucide-react';
import { cn } from '../../utils';
import { defineMessages, useIntl } from '../../i18n';
import { formatAppName } from '../../utils/conversionUtils';
import { AppWindowTitleBarModeContext } from './appWindowTitleBarMode';

const i18n = defineMessages({
  minimize: { id: 'appWindowTitleBar.minimize', defaultMessage: 'Minimize' },
  maximizeRestore: {
    id: 'appWindowTitleBar.maximizeRestore',
    defaultMessage: 'Maximize or restore',
  },
  close: { id: 'appWindowTitleBar.close', defaultMessage: 'Close' },
});

const winBtnClass =
  'no-drag grid h-full w-[42px] place-items-center text-text-secondary transition-colors hover:bg-background-tertiary hover:text-text-primary';

export const AppWindowTitleBar = () => {
  const intl = useIntl();
  const [searchParams] = useSearchParams();
  const { mode } = useContext(AppWindowTitleBarModeContext);
  const appName = searchParams.get('appName');
  const title = appName ? formatAppName(appName) : '';
  const appOwned = mode === 'app';

  return (
    <div
      className={cn(
        'titlebar-drag flex flex-shrink-0 select-none items-center bg-background-secondary',
        appOwned ? 'h-[28px]' : 'h-[36px]'
      )}
    >
      {appOwned ? (
        <div className="flex-1" />
      ) : (
        <div className="flex h-full min-w-0 flex-1 items-center gap-2 pl-3">
          <AppWindow className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
          <span className="truncate text-[13px] font-medium text-text-primary">{title}</span>
        </div>
      )}
      <div className="flex h-full items-center">
        <button
          onClick={() => window.electron.windowControls.minimize()}
          className={winBtnClass}
          aria-label={intl.formatMessage(i18n.minimize)}
          title={intl.formatMessage(i18n.minimize)}
        >
          <Minus className="size-3.5" />
        </button>
        <button
          onClick={() => window.electron.windowControls.maximizeToggle()}
          className={winBtnClass}
          aria-label={intl.formatMessage(i18n.maximizeRestore)}
          title={intl.formatMessage(i18n.maximizeRestore)}
        >
          <Square className="size-3.5" />
        </button>
        <button
          onClick={() => window.electron.windowControls.close()}
          className={cn(winBtnClass, 'hover:!bg-background-danger hover:!text-text-inverse')}
          aria-label={intl.formatMessage(i18n.close)}
          title={intl.formatMessage(i18n.close)}
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
};
