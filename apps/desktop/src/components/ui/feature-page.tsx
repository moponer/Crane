import React, { type ReactNode, type RefObject } from 'react';
import { cn } from '../../utils';

export interface FeaturePageProps {
  /** 页面标题（一句话说清这是哪类东西）。 */
  title: string;
  /** 标题下一行辅助说明；只写“这块能做什么”，不写宣传语。 */
  description?: ReactNode;
  /** 右上角主操作，最多两个。 */
  actions?: ReactNode;
  /** 标题与内容之间的工具条（搜索、开关、筛选）。 */
  toolbar?: ReactNode;
  /** full = 铺满（默认）；content = 限宽 1100px，阅读更稳。 */
  width?: 'full' | 'content';
  className?: string;
  scrollRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}

/**
 * 功能页统一骨架：标题 / 说明 / 操作 / 内容滚动区。
 * 所有功能页共用这一份间距与层级，避免每个页面各写一套 header。
 */
export const FeaturePage: React.FC<FeaturePageProps> = ({
  title,
  description,
  actions,
  toolbar,
  width = 'full',
  className,
  scrollRef,
  children,
}) => {
  const constrained = width === 'content' ? 'mx-auto w-full max-w-[1100px]' : undefined;

  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-background-primary', className)}>
      <header className="shrink-0 px-8 pb-4 pt-8">
        <div className={cn('flex items-center justify-between gap-4', constrained)}>
          <h1 className="min-w-0 truncate text-xl font-semibold tracking-[-0.01em] text-text-primary">
            {title}
          </h1>
          {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
        </div>
        {description ? (
          <p className={cn('mt-1.5 max-w-2xl text-sm leading-6 text-text-secondary', constrained)}>
            {description}
          </p>
        ) : null}
        {toolbar ? <div className={cn('mt-4', constrained)}>{toolbar}</div> : null}
      </header>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-8 pb-10">
        <div className={constrained}>{children}</div>
      </div>
    </div>
  );
};
