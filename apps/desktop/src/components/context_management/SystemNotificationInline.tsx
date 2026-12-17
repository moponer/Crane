import React from 'react';
import type { Message, SystemNotificationContent } from '../../types/message';
import { defineMessages, useIntl } from '../../i18n';

interface SystemNotificationInlineProps {
  notification: SystemNotificationContent;
}

const i18n = defineMessages({
  autoCompacting: {
    id: 'systemNotification.autoCompacting',
    defaultMessage:
      'Exceeded auto-compact threshold of {threshold}k tokens. Performing auto-compaction…',
  },
  compactionComplete: {
    id: 'systemNotification.compactionComplete',
    defaultMessage: 'Compaction complete',
  },
  contextCompacted: {
    id: 'systemNotification.contextCompacted',
    defaultMessage: 'Context compacted — earlier messages archived',
  },
});

// 引擎发出的自动压缩提示是英文硬编码，这里在渲染层做本地化，
// 匹配不上时保留原文，避免把其他系统通知吞掉。
const AUTO_COMPACT_RE =
  /^Exceeded auto-compact threshold of ([\d.,]+)k tokens\.\s*Performing auto-compaction\.{0,3}$/i;
const CONTEXT_COMPACTED_RE = /^Context compacted\s*[—–-]\s*earlier messages archived$/i;

export const SystemNotificationInline: React.FC<SystemNotificationInlineProps> = ({
  notification,
}) => {
  const intl = useIntl();
  const message = notification.msg.trim();
  if (message.toLowerCase() === 'compaction complete') {
    const label = intl.formatMessage(i18n.compactionComplete);
    return (
      <div
        role="separator"
        aria-label={label}
        data-testid="compaction-divider"
        className="my-4 flex items-center gap-3"
      >
        <span className="h-px flex-1 bg-border-primary" />
        <span className="text-xs font-medium text-text-tertiary">{label}</span>
        <span className="h-px flex-1 bg-border-primary" />
      </div>
    );
  }

  if (CONTEXT_COMPACTED_RE.test(message)) {
    return (
      <div className="text-xs text-text-secondary py-2 text-left">
        {intl.formatMessage(i18n.contextCompacted)}
      </div>
    );
  }

  const match = AUTO_COMPACT_RE.exec(message);
  const text = match
    ? intl.formatMessage(i18n.autoCompacting, { threshold: match[1] })
    : notification.msg;

  return <div className="text-xs text-text-secondary py-2 text-left">{text}</div>;
};

export function getInlineSystemNotification(
  message: Message
): SystemNotificationContent | undefined {
  return message.content.find(
    (content): content is SystemNotificationContent & { type: 'systemNotification' } =>
      content.type === 'systemNotification' && content.notificationType === 'inlineMessage'
  );
}
