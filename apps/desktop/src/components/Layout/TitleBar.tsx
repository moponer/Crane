// Windows/Linux 自绘标题栏（44px）：品牌 + 全局拖拽区 + 窗口控制。
// macOS 不走这里（原生交通灯 + hidden titlebar，见 App.tsx 的平台分支）。

import { Minus, Square, X } from 'lucide-react';
import { Goose } from '../icons/Goose';
import { cn } from '../../utils';

const winBtnClass =
  'no-drag grid h-[30px] w-[42px] place-items-center text-text-secondary transition-colors hover:bg-background-tertiary hover:text-text-primary';

export const TitleBar: React.FC = () => {
  return (
    <div className="titlebar-drag flex h-[44px] flex-shrink-0 select-none items-center bg-background-secondary">
      {/* 品牌区（可拖拽） */}
      <div className="flex h-full flex-1 items-center gap-2 pl-3">
        <Goose className="size-4 text-text-secondary" />
        <span className="text-sm font-semibold text-text-primary">Crane</span>
      </div>
      {/* 窗口控制 */}
      <div className="flex items-center">
        <button
          onClick={() => window.electron.windowControls.minimize()}
          className={winBtnClass}
          aria-label="最小化"
          title="最小化"
        >
          <Minus className="size-4" />
        </button>
        <button
          onClick={() => window.electron.windowControls.maximizeToggle()}
          className={winBtnClass}
          aria-label="最大化/还原"
          title="最大化/还原"
        >
          <Square className="size-3.5" />
        </button>
        <button
          onClick={() => window.electron.windowControls.close()}
          className={cn(winBtnClass, 'hover:!bg-background-danger hover:!text-text-inverse')}
          aria-label="关闭"
          title="关闭"
        >
          <X className="size-4" />
        </button>
      </div>
    </div>
  );
};
