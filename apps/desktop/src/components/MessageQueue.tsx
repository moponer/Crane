import React, { useRef, useState } from 'react';
import { X, Send, GripVertical, Zap, ChevronDown, ChevronUp } from 'lucide-react';
import { Button } from './ui/button';
import { ImageData } from '../types/message';
import { getTextDirection } from '../utils/textDirection';
import { defineMessages, useIntl } from '../i18n';

const i18n = defineMessages({
  paused: {
    id: 'messageQueue.paused',
    defaultMessage: 'Paused',
  },
  sendNow: {
    id: 'messageQueue.sendNow',
    defaultMessage: 'Send this message now',
  },
  expandQueue: {
    id: 'messageQueue.expandQueue',
    defaultMessage: 'Expand queue',
  },
  queuePausedCompact: {
    id: 'messageQueue.queuePausedCompact',
    defaultMessage: 'Queue paused - click "Send" or add new message to resume',
  },
  queuePaused: {
    id: 'messageQueue.queuePaused',
    defaultMessage: 'Queue Paused',
  },
  messageQueue: {
    id: 'messageQueue.messageQueue',
    defaultMessage: 'Message Queue',
  },
  messageCount: {
    id: 'messageQueue.messageCount',
    defaultMessage: '{count, plural, one {# message} other {# messages}} {status}',
  },
  waiting: {
    id: 'messageQueue.waiting',
    defaultMessage: 'waiting',
  },
  queued: {
    id: 'messageQueue.queued',
    defaultMessage: 'queued',
  },
  clearAll: {
    id: 'messageQueue.clearAll',
    defaultMessage: 'Clear All',
  },
  collapseQueue: {
    id: 'messageQueue.collapseQueue',
    defaultMessage: 'Collapse queue',
  },
  queuePausedExpanded: {
    id: 'messageQueue.queuePausedExpanded',
    defaultMessage: 'Queue paused by interruption. Use "Send Now" or add a new message to resume.',
  },
  save: {
    id: 'messageQueue.save',
    defaultMessage: 'Save',
  },
  cancel: {
    id: 'messageQueue.cancel',
    defaultMessage: 'Cancel',
  },
  clickToEdit: {
    id: 'messageQueue.clickToEdit',
    defaultMessage: '{content} (Click to edit)',
  },
  cannotSendWhileEditing: {
    id: 'messageQueue.cannotSendWhileEditing',
    defaultMessage: 'Cannot send while editing',
  },
  stopAndSend: {
    id: 'messageQueue.stopAndSend',
    defaultMessage: 'Stop current processing and send this message now',
  },
  removeFromQueue: {
    id: 'messageQueue.removeFromQueue',
    defaultMessage: 'Remove this message from queue',
  },
  dragToReorder: {
    id: 'messageQueue.dragToReorder',
    defaultMessage: 'Drag messages to reorder priority',
  },
  queuedJustNow: {
    id: 'messageQueue.queuedJustNow',
    defaultMessage: 'just now',
  },
  queuedMinutesAgo: {
    id: 'messageQueue.queuedMinutesAgo',
    defaultMessage: '{count}m ago',
  },
  queuedHoursAgo: {
    id: 'messageQueue.queuedHoursAgo',
    defaultMessage: '{count}h ago',
  },
  upNext: {
    id: 'messageQueue.upNext',
    defaultMessage: 'Up next',
  },
});

export interface QueuedMessage {
  id: string;
  content: string;
  timestamp: number;
  images: ImageData[];
}

interface MessageQueueProps {
  queuedMessages: QueuedMessage[];
  onRemoveMessage: (id: string) => void;
  onClearQueue: () => void;
  onStopAndSend?: (messageId: string) => void;
  onEditMessage?: (messageId: string, newContent: string) => void;
  onTriggerQueueProcessing?: () => void;
  editingMessageIdRef?: React.MutableRefObject<string | null>;
  onReorderMessages?: (reorderedMessages: QueuedMessage[]) => void;
  sendingMessageIds?: ReadonlySet<string>;
  className?: string;
  isPaused?: boolean;
}

export const MessageQueue: React.FC<MessageQueueProps> = ({
  queuedMessages,
  onRemoveMessage,
  onClearQueue,
  onStopAndSend,
  onEditMessage,
  onTriggerQueueProcessing,
  editingMessageIdRef,
  onReorderMessages,
  sendingMessageIds,
  className = '',
  isPaused = false,
}) => {
  const intl = useIntl();
  const [isExpanded, setIsExpanded] = useState(true);
  const [draggedItem, setDraggedItem] = useState<string | null>(null);
  const [dragOverItem, setDragOverItem] = useState<string | null>(null);
  const [hoveredMessage, setHoveredMessage] = useState<string | null>(null);
  const [editingMessage, setEditingMessage] = useState<string | null>(null);
  const [editContent, setEditContent] = useState<string>('');
  const onTriggerQueueProcessingRef = useRef(onTriggerQueueProcessing);
  onTriggerQueueProcessingRef.current = onTriggerQueueProcessing;
  const isSendingMessage = (messageId: string) => sendingMessageIds?.has(messageId) ?? false;

  if (queuedMessages.length === 0) {
    return null;
  }

  const handleDragStart = (e: React.DragEvent, messageId: string) => {
    if (isSendingMessage(messageId)) {
      e.preventDefault();
      return;
    }

    setDraggedItem(messageId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/html', messageId);
  };

  const handleDragOver = (e: React.DragEvent, messageId: string) => {
    if (isSendingMessage(messageId)) {
      return;
    }

    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverItem(messageId);
  };

  const handleDragLeave = () => {
    setDragOverItem(null);
  };

  const handleDrop = (e: React.DragEvent, targetMessageId: string) => {
    e.preventDefault();

    if (!draggedItem || !onReorderMessages || isSendingMessage(targetMessageId)) return;

    const draggedIndex = queuedMessages.findIndex((msg) => msg.id === draggedItem);
    const targetIndex = queuedMessages.findIndex((msg) => msg.id === targetMessageId);

    if (draggedIndex === -1 || targetIndex === -1 || draggedIndex === targetIndex) {
      setDraggedItem(null);
      setDragOverItem(null);
      return;
    }

    const newMessages = [...queuedMessages];
    const [removed] = newMessages.splice(draggedIndex, 1);
    newMessages.splice(targetIndex, 0, removed);

    onReorderMessages(newMessages);
    setDraggedItem(null);
    setDragOverItem(null);
  };

  const handleDragEnd = () => {
    setDraggedItem(null);
    setDragOverItem(null);
  };

  // 相对时间走 i18n；刚入队的消息不显示「just now」这种没信息量的时间。
  const formatTimestamp = (timestamp: number) => {
    const diff = Date.now() - timestamp;
    if (diff < 60_000) return null;
    if (diff < 3_600_000) {
      return intl.formatMessage(i18n.queuedMinutesAgo, { count: Math.floor(diff / 60_000) });
    }
    return intl.formatMessage(i18n.queuedHoursAgo, { count: Math.floor(diff / 3_600_000) });
  };

  const nextMessage = queuedMessages[0];
  const remainingCount = queuedMessages.length - 1;
  const nextMessageIsSending = isSendingMessage(nextMessage.id);
  const hasSendingMessages = queuedMessages.some((message) => isSendingMessage(message.id));

  // Compact View
  if (!isExpanded) {
    return (
      <div className={`relative ${className}`}>
        {/* Compact Header */}
        <div
          className="flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 transition-colors hover:bg-background-secondary/60"
          onClick={() => setIsExpanded(true)}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div
              className={`size-1.5 shrink-0 rounded-full ${
                isPaused ? 'bg-background-warning' : 'bg-background-info'
              }`}
            />
            <span className="shrink-0 text-xs font-medium text-text-primary">
              {isPaused ? intl.formatMessage(i18n.paused) : intl.formatMessage(i18n.upNext)}
            </span>

            {/* Next message preview */}
            <p
              dir={getTextDirection(nextMessage.content) ?? undefined}
              className="min-w-0 flex-1 truncate text-xs text-text-secondary"
              title={nextMessage.content}
            >
              {nextMessage.content}
            </p>

            {/* Queue count */}
            {remainingCount > 0 && (
              <span className="shrink-0 rounded-full bg-background-tertiary px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-text-secondary">
                +{remainingCount}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {/* Quick Send Now button */}
            {onStopAndSend && (
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  if (nextMessageIsSending) return;
                  onStopAndSend(nextMessage.id);
                }}
                disabled={nextMessageIsSending}
                className="size-6 p-0 text-text-tertiary hover:bg-background-secondary hover:text-text-primary"
                title={intl.formatMessage(i18n.sendNow)}
              >
                <Send className="size-3" />
              </Button>
            )}

            {/* Expand button */}
            <Button
              variant="ghost"
              size="sm"
              className="size-6 p-0 text-text-tertiary hover:text-text-primary"
              title={intl.formatMessage(i18n.expandQueue)}
            >
              <ChevronDown className="size-3.5" />
            </Button>
          </div>
        </div>

        {/* Paused state indicator */}
        {isPaused && (
          <div className="border-t border-border-warning/40 bg-background-warning/10 px-3 py-1">
            <div className="flex items-center gap-1.5 text-[11px] text-text-warning">
              <Zap className="size-3 shrink-0" />
              <span className="truncate">{intl.formatMessage(i18n.queuePausedCompact)}</span>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Expanded View
  return (
    <div className={`relative flex flex-col ${className}`}>
      {/* Expanded Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-primary/30 bg-background-primary px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <div
            className={`size-1.5 shrink-0 rounded-full ${
              isPaused ? 'bg-background-warning' : 'bg-background-info'
            }`}
          />
          <span className="shrink-0 text-xs font-medium text-text-primary">
            {isPaused
              ? intl.formatMessage(i18n.queuePaused)
              : intl.formatMessage(i18n.messageQueue)}
          </span>
          <span className="truncate text-[11px] text-text-tertiary">
            {intl.formatMessage(i18n.messageCount, {
              count: queuedMessages.length,
              status: isPaused ? intl.formatMessage(i18n.waiting) : intl.formatMessage(i18n.queued),
            })}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {queuedMessages.length > 1 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onClearQueue}
              disabled={hasSendingMessages}
              className="h-6 px-2 text-[11px] text-text-tertiary transition-colors hover:bg-background-danger/10 hover:text-text-danger"
            >
              {intl.formatMessage(i18n.clearAll)}
            </Button>
          )}

          <Button
            variant="ghost"
            size="sm"
            onClick={() => setIsExpanded(false)}
            className="size-6 p-0 text-text-tertiary hover:text-text-primary"
            title={intl.formatMessage(i18n.collapseQueue)}
          >
            <ChevronUp className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* Status Banner for Paused State */}
      {isPaused && (
        <div className="border-b border-border-warning/40 bg-background-warning/10 px-3 py-1">
          <div className="flex items-center gap-1.5 text-[11px] text-text-warning">
            <Zap className="size-3 shrink-0" />
            <span className="truncate">{intl.formatMessage(i18n.queuePausedExpanded)}</span>
          </div>
        </div>
      )}

      {/* Message Bubbles */}
      {/*
        高度策略：单条消息压成一行，容器上限随条目数增长但有天花板，
        保证队列再长也不会把输入框挤出视口（原来固定 max-h-80 会在窄窗口下顶掉输入区）。
      */}
      <div
        className="min-h-0 flex-1 overflow-y-auto bg-background-primary px-2 py-1.5"
        style={{ maxHeight: 'min(38vh, 15rem)' }}
      >
        <div className="space-y-1">
          {queuedMessages.map((message, index) => {
            const isSending = isSendingMessage(message.id);
            const isEditing = editingMessage === message.id;
            const isNext = index === 0;
            return (
              <div
                key={message.id}
                className="group relative"
                draggable={Boolean(onReorderMessages && !isSending)}
                onDragStart={(e) => handleDragStart(e, message.id)}
                onDragOver={(e) => handleDragOver(e, message.id)}
                onDragLeave={handleDragLeave}
                onDrop={(e) => handleDrop(e, message.id)}
                onDragEnd={handleDragEnd}
                onMouseEnter={() => setHoveredMessage(message.id)}
                onMouseLeave={() => setHoveredMessage(null)}
              >
                <div
                  className={`relative flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors ${
                    draggedItem === message.id
                      ? 'opacity-50'
                      : dragOverItem === message.id
                        ? 'bg-background-success/15 ring-1 ring-border-success'
                        : hoveredMessage === message.id
                          ? 'bg-background-tertiary'
                          : isNext
                            ? 'bg-background-info/5'
                            : 'hover:bg-background-tertiary/70'
                  } ${isSending ? 'opacity-50' : ''}`}
                >
                  {/* 序号兼拖拽把手：悬停时替换为抓手图标，省掉独立一列 */}
                  <div
                    className={`grid size-5 shrink-0 place-items-center rounded-full text-[10px] font-semibold tabular-nums ${
                      isNext
                        ? 'bg-background-info text-text-inverse'
                        : 'bg-background-tertiary text-text-secondary'
                    }`}
                    title={
                      onReorderMessages ? intl.formatMessage(i18n.dragToReorder) : undefined
                    }
                  >
                    {onReorderMessages && !isSending && hoveredMessage === message.id ? (
                      <GripVertical className="size-3 cursor-grab active:cursor-grabbing" />
                    ) : (
                      index + 1
                    )}
                  </div>

                  {/* 内容：单行，编辑时就地换成输入框 */}
                  <div className="min-w-0 flex-1">
                    {isEditing ? (
                      <div className="flex items-center gap-1.5">
                        <textarea
                          value={editContent}
                          onChange={(e) => setEditContent(e.target.value)}
                          disabled={isSending}
                          dir={getTextDirection(editContent) ?? undefined}
                          className="w-full resize-none rounded border border-border-primary bg-background-primary px-1.5 py-1 text-xs focus:border-border-info/60 focus:outline-none focus:ring-2 focus:ring-ring-info/30"
                          rows={Math.min(Math.ceil(editContent.length / 60), 3)}
                          autoFocus
                        />
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={isSending}
                          onClick={() => {
                            if (isSending) return;
                            if (onEditMessage) onEditMessage(message.id, editContent);
                            setEditingMessage(null);
                            if (editingMessageIdRef) editingMessageIdRef.current = null;
                            if (onTriggerQueueProcessing) {
                              setTimeout(() => onTriggerQueueProcessingRef.current?.(), 100);
                            }
                            setEditContent('');
                          }}
                          className="h-6 shrink-0 px-1.5 text-[11px]"
                        >
                          {intl.formatMessage(i18n.save)}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setEditingMessage(null);
                            if (editingMessageIdRef) editingMessageIdRef.current = null;
                            if (onTriggerQueueProcessing) {
                              setTimeout(() => onTriggerQueueProcessingRef.current?.(), 100);
                            }
                            setEditContent('');
                          }}
                          className="h-6 shrink-0 px-1.5 text-[11px]"
                        >
                          {intl.formatMessage(i18n.cancel)}
                        </Button>
                      </div>
                    ) : (
                      <p
                        dir={getTextDirection(message.content) ?? undefined}
                        className={`truncate rounded px-0.5 text-xs leading-5 ${
                          isSending
                            ? 'cursor-not-allowed text-text-secondary'
                            : 'cursor-pointer text-text-primary hover:bg-background-secondary/60'
                        }`}
                        title={intl.formatMessage(i18n.clickToEdit, {
                          content: message.content,
                        })}
                        onClick={() => {
                          if (isSending) return;
                          setEditingMessage(message.id);
                          if (editingMessageIdRef) editingMessageIdRef.current = message.id;
                          setEditContent(message.content);
                        }}
                      >
                        {message.content}
                      </p>
                    )}
                  </div>

                  {/* 右侧：相对时间 + 操作，平时只显示时间，悬停才露出按钮 */}
                  <div className="flex shrink-0 items-center gap-0.5">
                    {formatTimestamp(message.timestamp) ? (
                      <span className="text-[10px] text-text-tertiary tabular-nums">
                        {formatTimestamp(message.timestamp)}
                      </span>
                    ) : null}
                    {onStopAndSend && !isSending && (
                      <button
                        onClick={() => onStopAndSend(message.id)}
                        disabled={isEditing}
                        className="rounded p-1 text-text-tertiary opacity-0 transition-opacity hover:bg-background-secondary hover:text-text-primary group-hover:opacity-100 disabled:opacity-30"
                        title={
                          isEditing
                            ? intl.formatMessage(i18n.cannotSendWhileEditing)
                            : intl.formatMessage(i18n.stopAndSend)
                        }
                      >
                        <Send className="size-3" />
                      </button>
                    )}
                    <button
                      onClick={() => onRemoveMessage(message.id)}
                      disabled={isSending}
                      className="rounded p-1 text-text-tertiary opacity-0 transition-opacity hover:bg-background-danger/15 hover:text-text-danger group-hover:opacity-100 disabled:opacity-30"
                      title={intl.formatMessage(i18n.removeFromQueue)}
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Drag instructions */}
      {onReorderMessages && queuedMessages.length > 1 && (
        <div className="flex items-center gap-1.5 px-3 pb-1.5 pt-0.5 text-[10px] text-text-tertiary">
          <GripVertical className="size-2.5" />
          <span>{intl.formatMessage(i18n.dragToReorder)}</span>
        </div>
      )}
    </div>
  );
};

export default MessageQueue;
