import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { defineMessages, useIntl } from '../../i18n';
import { cn } from '../../utils';

/** 超过这个行数默认收起；短输出保持展开。 */
export const CODE_COLLAPSE_LINES = 30;

const i18n = defineMessages({
  expandAll: {
    id: 'codeBlock.expandAll',
    defaultMessage: 'Show all {lines} lines',
  },
  collapse: {
    id: 'codeBlock.collapse',
    defaultMessage: 'Collapse',
  },
  doubleClickHint: {
    id: 'codeBlock.doubleClickHint',
    defaultMessage: 'Double-click to expand or collapse',
  },
});

export function useCodeCollapse(lineCount: number) {
  const isLong = lineCount > CODE_COLLAPSE_LINES;
  const [expanded, setExpanded] = useState(!isLong);

  // 流式输出从短变长时不强制收起；从长变短时自动展开，避免按钮显示"显示全部 3 行"。
  useEffect(() => {
    if (!isLong) setExpanded(true);
  }, [isLong]);

  const toggle = useCallback(() => setExpanded(value => !value), []);
  return { isLong, expanded, toggle };
}

export const CODE_COLLAPSE_MASK = {
  maskImage: 'linear-gradient(to bottom, black 70%, transparent 98%)',
  WebkitMaskImage: 'linear-gradient(to bottom, black 70%, transparent 98%)',
} as const;

export const CodeCollapseBar: React.FC<{
  isLong: boolean;
  expanded: boolean;
  lines: number;
  onToggle: () => void;
  align?: 'left' | 'right';
}> = ({ isLong, expanded, lines, onToggle, align = 'right' }) => {
  const intl = useIntl();
  if (!isLong) return null;

  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-0 z-10 flex pb-2',
        expanded
          ? cn(
              align === 'left' ? 'justify-start pl-2' : 'justify-end pr-2',
              'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'
            )
          : 'justify-center'
      )}
    >
      <button
        type="button"
        onClick={event => {
          event.stopPropagation();
          onToggle();
        }}
        onDoubleClick={event => event.stopPropagation()}
        aria-expanded={expanded}
        title={intl.formatMessage(i18n.doubleClickHint)}
        className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-border-secondary bg-background-primary/95 px-3 py-1 text-[11px] font-medium text-text-secondary shadow-sm backdrop-blur transition-colors hover:bg-background-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-info/60"
      >
        {expanded ? (
          <ChevronUp className="h-3.5 w-3.5" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5" />
        )}
        {expanded ? intl.formatMessage(i18n.collapse) : intl.formatMessage(i18n.expandAll, { lines })}
      </button>
    </div>
  );
};
