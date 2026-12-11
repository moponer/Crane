// 应用面板窗口的自绘标题栏（frame:false）。
// 与应用内的界面配合，替代项目默认的 Crane TitleBar，让窗口只有一个「应用自己的」标题栏。
// macOS 走原生隐藏标题栏，不渲染这里。

import { AppWindow, Minus, Square, X } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { cn } from '../../utils';
import { formatAppName } from '../../utils/conversionUtils';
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
  'no-drag grid h-[30px] w-[42px] place-items-center text-text-secondary transition-colors hover:bg-background-tertiary hover:text-text-primary';

export const AppWindowTitleBar: React.FC = () => {
  const intl = useIntl();
  const [searchParams] = useSearchParams();
  const appName = searchParams.get('appName');
  const title = appName ? formatAppName(appName) : '';

  return (
    <div className="titlebar-drag flex h-[36px] flex-shrink-0 select-none items-center bg-background-secondary">
      {/* 应用品牌区（拖拽由外层 titlebar-drag 提供） */}
      <div className="flex h-full flex-1 items-center gap-2 pl-3">
        <AppWindow className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
        <span className="truncate text-[13px] font-medium text-text-primary">{title}</span>
      </div>
      {/* 窗口控制 */}
      <div className="flex items-center">
        <button
          onClick={() => window.electron.windowControls.minimize()}
          className={winBtnClass}
          aria-label={intl.formatMessage(i18n.minimize)}
          title={intl.formatMessage(i18n.minimize)}
        >
          <Minus className="size-4" />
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
          <X className="size-4" />
        </button>
      </div>
    </div>
  );
};
