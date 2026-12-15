import { defineMessages, useIntl } from '../../i18n';
import { formatTokenCount } from '../../utils/usageFormatting';

interface ContextWindowIndicatorProps {
  totalTokens: number;
  tokenLimit: number;
  onOpen?: () => void;
}

const i18n = defineMessages({
  open: {
    id: 'contextWindowIndicator.open',
    defaultMessage: '{used} of {limit} tokens used. Show what is in the context window',
  },
});

const getTextColor = (percentage: number): string => {
  if (percentage <= 75) return 'text-text-tertiary';
  if (percentage <= 90) return 'text-text-warning';
  return 'text-text-danger';
};

export function ContextWindowIndicator({
  totalTokens,
  tokenLimit,
  onOpen,
}: ContextWindowIndicatorProps) {
  const intl = useIntl();
  if (!tokenLimit) return null;

  const percentage = Math.round((totalTokens / tokenLimit) * 100);
  const used = formatTokenCount(totalTokens);
  const limit = formatTokenCount(tokenLimit);
  const content = (
    <span className={`shrink-0 whitespace-nowrap text-[13px] tabular-nums ${getTextColor(percentage)}`}>
      {used} / {limit}
    </span>
  );

  if (!onOpen) {
    return <div className="flex h-full items-center">{content}</div>;
  }

  return (
    <button
      type="button"
      aria-label={intl.formatMessage(i18n.open, { used, limit })}
      className="flex h-full shrink-0 cursor-pointer items-center rounded px-1 hover:bg-background-secondary"
      onClick={onOpen}
    >
      {content}
    </button>
  );
}
