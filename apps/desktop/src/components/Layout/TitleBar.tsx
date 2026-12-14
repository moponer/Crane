// Windows/Linux 自绘标题栏：44px 高，品牌区 + 全窗口拖拽区 + 窗口控制。
// macOS 不渲染这里（原生标题栏 + hidden titlebar，由 App.tsx 做平台分支）。

import { Minus, Square, X } from 'lucide-react';
import { CraneAnimated } from '../icons/CraneAnimated';
import { cn } from '../../utils';
import { defineMessages, useIntl } from '../../i18n';

// 导航折叠按钮文案：macOS 没有 TitleBar，仍由 AppLayout 渲染左上角悬浮按钮，文案在这里共用。
export const navToggleMessages = defineMessages({
  openNavigation: {
    id: 'appLayout.openNavigation',
    defaultMessage: 'Open navigation',
  },
  collapseNavigation: {
    id: 'appLayout.collapseNavigation',
    defaultMessage: 'Collapse navigation',
  },
});

const i18n = defineMessages({
  minimize: {
    id: 'titleBar.minimize',
    defaultMessage: 'Minimize',
  },
  maximizeRestore: {
    id: 'titleBar.maximizeRestore',
    defaultMessage: 'Maximize or restore',
  },
  close: {
    id: 'titleBar.close',
    defaultMessage: 'Close',
  },
});

const winBtnClass =
  'no-drag grid h-[30px] w-[42px] place-items-center text-text-secondary transition-colors hover:bg-background-tertiary hover:text-text-primary';

export const TitleBar: React.FC = () => {
  const intl = useIntl();
  return (
    <div className="titlebar-drag flex h-[44px] flex-shrink-0 select-none items-center bg-background-secondary">
      {/* 品牌区（不参与拖拽） */}
      <div className="flex h-full flex-1 items-center gap-2 pl-3">
        <CraneAnimated size={20} className="opacity-80 dark:brightness-0 dark:invert" />
        <span className="text-sm font-semibold text-text-primary">Crane</span>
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
