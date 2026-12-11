// 应用面板窗口的细窗控条（frame:false）。
// 应用自带标题栏（UI 顶部的 data-crane-titlebar），这里只保留拖拽区与窗口控制，
// 不再画 Crane 品牌，避免与「应用自己的标题栏」重复成两条。

import { Minus, Square, X } from 'lucide-react';
import { cn } from '../../utils';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  minimize: { id: 'appWindowTitleBar.minimize', defaultMessage: 'Minimize' },
  maximizeRestore: {
    id: 'appWindowTitleBar.maximizeRestore',
    defaultMessage: 'Maximize or restore',
  },
  close: { id: 'appWindowTitleBar.close', defaultMessage: 'Close' },
});

const winBtnClass =
  'no-drag grid h-[26px] w-[42px] place-items-center text-text-secondary transition-colors hover:bg-background-tertiary hover:text-text-primary';

export const AppWindowTitleBar = () => {
  const intl = useIntl();
  return (
    <div className="titlebar-drag flex h-[28px] flex-shrink-0 select-none items-center bg-background-secondary">
      <div className="flex-1" />
      <div className="flex items-center">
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
