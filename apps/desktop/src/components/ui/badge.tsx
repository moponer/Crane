import React, { type ReactNode } from 'react';
import { cn } from '../../utils';

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const toneClass: Record<BadgeTone, string> = {
  neutral: 'bg-background-tertiary text-text-secondary',
  info: 'bg-background-info/10 text-text-info',
  success: 'bg-background-success/10 text-text-success',
  warning: 'bg-background-warning/10 text-text-warning',
  danger: 'bg-background-danger/10 text-text-danger',
};

export interface BadgeProps {
  tone?: BadgeTone;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}

/** 状态/标签统一胶囊；颜色只走语义令牌，不写死绿/橙/红。 */
export const Badge: React.FC<BadgeProps> = ({ tone = 'neutral', dot, children, className }) => (
  <span
    className={cn(
      'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-5',
      toneClass[tone],
      className
    )}
  >
    {dot ? <span className="size-1.5 rounded-full bg-current" /> : null}
    {children}
  </span>
);
