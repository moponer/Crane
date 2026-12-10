import React, { type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../utils';

export interface ListRowProps {
  title: ReactNode;
  subtitle?: ReactNode;
  /** 标题右侧的状态/标签。 */
  badges?: ReactNode;
  /** 副标题下方的次要信息（时间、路径、数量）。 */
  meta?: ReactNode;
  /** 左侧图标块；不传则不占位。 */
  icon?: ReactNode;
  /** 右侧操作，默认悬停显现；always 用于需要一直可见的页面。 */
  actions?: ReactNode;
  showActions?: 'hover' | 'always';
  onClick?: () => void;
  className?: string;
}

/**
 * 列表行：图标 + 标题 + 副标题 + 右侧操作。
 * 行本身不描边，靠 hover 底色与间距分层；卡片场景用 CardGrid + row。
 */
export const ListRow: React.FC<ListRowProps> = ({
  title,
  subtitle,
  badges,
  meta,
  icon,
  actions,
  showActions = 'hover',
  onClick,
  className,
}) => {
  const interactive = Boolean(onClick);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!interactive) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onClick?.();
    }
  };

  return (
    <div
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={onClick}
      onKeyDown={handleKeyDown}
      className={cn(
        'group flex items-start gap-3 rounded-lg px-3 py-2.5 outline-none transition-colors',
        interactive && 'cursor-pointer hover:bg-background-secondary',
        'focus-visible:ring-2 focus-visible:ring-ring-info/30',
        className
      )}
    >
      {icon ? (
        <div className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-md bg-background-tertiary text-text-secondary">
          {icon}
        </div>
      ) : null}

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-x-2">
          <h3 className="min-w-0 truncate text-sm font-medium text-text-primary">{title}</h3>
          {badges ? <div className="flex shrink-0 items-center gap-1">{badges}</div> : null}
        </div>
        {subtitle ? (
          <p className="mt-0.5 line-clamp-2 break-words text-xs leading-5 text-text-secondary">
            {subtitle}
          </p>
        ) : null}
        {meta ? (
          <div className="mt-1 flex min-w-0 items-center gap-x-3 text-xs text-text-tertiary">
            {meta}
          </div>
        ) : null}
      </div>

      {actions ? (
        <div
          className={cn(
            'flex shrink-0 items-center gap-1 transition-opacity group-focus-within:opacity-100',
            showActions === 'hover'
              ? 'opacity-0 group-hover:opacity-100'
              : 'opacity-100'
          )}
          onClick={(event) => event.stopPropagation()}
        >
          {actions}
        </div>
      ) : null}
    </div>
  );
};

/** 响应式卡片网格：按容器宽度分列，窗口宽窄都不挤压。 */
export const CardGrid: React.FC<{ children: ReactNode; className?: string }> = ({
  children,
  className,
}) => (
  <div className="@container">
    <div className={cn('grid gap-3 @md:grid-cols-2 @4xl:grid-cols-3 @6xl:grid-cols-4', className)}>
      {children}
    </div>
  </div>
);
