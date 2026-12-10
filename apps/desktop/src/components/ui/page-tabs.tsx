import React from 'react';
import { cn } from '../../utils';

export interface PageTabItem {
  id: string;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
}

export interface PageTabsProps {
  items: PageTabItem[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
}

/**
 * 聚合页的页内分段控件。与项目里既有的按钮组风格一致（模块页曾用同款），
 * 只用语义令牌，不写死色值。
 */
export const PageTabs: React.FC<PageTabsProps> = ({ items, value, onChange, className }) => (
  <div role="tablist" className={cn('flex flex-wrap items-center gap-1.5', className)}>
    {items.map((item) => {
      const Icon = item.icon;
      const active = item.id === value;
      return (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={active}
          onClick={() => onChange(item.id)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-info/60',
            active
              ? 'border-border-info bg-background-info/10 text-text-info'
              : 'border-border-primary text-text-secondary hover:bg-background-secondary'
          )}
        >
          {Icon ? <Icon className="size-3.5" /> : null}
          {item.label}
        </button>
      );
    })}
  </div>
);
