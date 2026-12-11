import { useMemo, useState } from 'react';
import { CheckCircle2, ChevronDown, Circle, ListTodo, Loader2, XCircle } from 'lucide-react';
import { defineMessages, useIntl } from '../i18n';
import { getToolRequests, type Message } from '../types/message';
import { cn } from '../utils';

const i18n = defineMessages({
  title: { id: 'todoPanel.title', defaultMessage: 'Tasks' },
  done: { id: 'todoPanel.done', defaultMessage: 'done' },
  active: { id: 'todoPanel.active', defaultMessage: 'in progress' },
  failed: { id: 'todoPanel.failed', defaultMessage: 'failed' },
  pending: { id: 'todoPanel.pending', defaultMessage: 'pending' },
});

export type TodoStatus = 'done' | 'active' | 'failed' | 'pending';

export interface TodoItem {
  status: TodoStatus;
  text: string;
}

/**
 * The engine's todo tool stores free-form planning notes without status
 * markers. While a turn is running, show the first unfinished note as active
 * so the panel does not claim "0 in progress" during visible work.
 *
 * 只在确实还有未完成项时才提升；全部完成时不再制造一个假的 active，
 * 否则 turn 结束后会留下一个永远转圈的条目。
 */
export function withRunningStatus(items: TodoItem[], running: boolean): TodoItem[] {
  if (!running || items.some((item) => item.status === 'active')) return items;
  if (items.every((item) => item.status === 'done' || item.status === 'failed')) return items;
  const firstPending = items.findIndex((item) => item.status === 'pending');
  if (firstPending === -1) return items;
  return items.map((item, index) =>
    index === firstPending ? { ...item, status: 'active' } : item
  );
}

/**
 * `chatState` 由 ACP 的 turn 结束回调驱动；引擎没回结束信号时它会停在
 * Thinking/Streaming，让任务面板一直转圈。这里用对话本身的形态兜底：
 * 最后一条是 assistant 且没有待处理的工具请求，就认为这一轮已经结束。
 */
export function isTurnLikelySettled(messages: Message[]): boolean {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant') return false;
  return getToolRequests(last).length === 0;
}

const CHECKBOX_RE = /^[-*]\s*\[([ xX~>\-.!fF])\]\s*(.*)$/;
const NUMBERED_RE = /^\d+[.)]\s*(.*)$/;
const DONE_EMOJI_RE = /^(✅|✔️?|☑️?)\s*/;
const FAILED_EMOJI_RE = /^(❌|✗|✘|⚠️?|🚫|🛑)\s*/;
const ACTIVE_EMOJI_RE = /^(🔄|🚧|⏳|▶️?)\s*/;

/** Parse the free-form todo_write content into rows with a coarse status. */
export function parseTodoContent(content: string): TodoItem[] {
  const items: TodoItem[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    let status: TodoStatus = 'pending';
    let text = line;

    const checkbox = CHECKBOX_RE.exec(line);
    if (checkbox) {
      const mark = checkbox[1].toLowerCase();
      status =
        mark === 'x'
          ? 'done'
          : mark === '!'
            ? 'failed'
            : mark === 'f'
              ? 'failed'
              : mark === '~' || mark === '>' || mark === '-'
                ? 'active'
                : 'pending';
      text = checkbox[2];
    } else {
      const numbered = NUMBERED_RE.exec(line);
      if (numbered) {
        text = numbered[1];
      } else if (line.startsWith('- ') || line.startsWith('* ')) {
        text = line.slice(2);
      }
      if (DONE_EMOJI_RE.test(text)) {
        status = 'done';
        text = text.replace(DONE_EMOJI_RE, '');
      } else if (FAILED_EMOJI_RE.test(text)) {
        status = 'failed';
        text = text.replace(FAILED_EMOJI_RE, '');
      } else if (ACTIVE_EMOJI_RE.test(text)) {
        status = 'active';
        text = text.replace(ACTIVE_EMOJI_RE, '');
      }
    }

    text = text.replace(/\*\*/g, '').trim();
    if (text) items.push({ status, text });
  }
  return items;
}

/** Find the newest todo_write tool call in the conversation. */
export function latestTodoEntry(
  messages: Message[]
): { content: string; messageIndex: number } | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const requests = getToolRequests(messages[index]);
    for (let requestIndex = requests.length - 1; requestIndex >= 0; requestIndex -= 1) {
      const raw = requests[requestIndex].toolCall as unknown;
      const wrapped =
        raw && typeof raw === 'object' && (raw as { status?: unknown }).status === 'success'
          ? (raw as { value?: unknown }).value
          : raw;
      if (!wrapped || typeof wrapped !== 'object') continue;
      const call = wrapped as { name?: unknown; arguments?: unknown };
      const name = typeof call.name === 'string' ? call.name : '';
      if (!name.toLowerCase().includes('todo_write')) continue;
      const args = call.arguments as Record<string, unknown> | undefined;
      const content = args?.content;
      if (typeof content === 'string' && content.trim()) {
        return { content, messageIndex: index };
      }
    }
  }
  return null;
}

export function latestTodoContent(messages: Message[]): string | null {
  return latestTodoEntry(messages)?.content ?? null;
}

/**
 * Hide a completed checklist once the user starts a new turn. The panel stays
 * visible while the final answer is being written, then disappears on the next
 * user message unless a new todo_write replaces it.
 */
export function shouldHideCompletedTodo(messages: Message[]): boolean {
  const entry = latestTodoEntry(messages);
  if (entry === null) return false;
  const items = parseTodoContent(entry.content);
  if (items.length === 0 || !items.every((item) => item.status === 'done')) return false;
  return messages
    .slice(entry.messageIndex + 1)
    .some((message) => message.role === 'user');
}

export default function TodoPanel({
  messages,
  running = false,
}: {
  messages: Message[];
  running?: boolean;
}) {
  const intl = useIntl();
  const content = useMemo(() => latestTodoContent(messages), [messages]);
  const items = useMemo(() => (content ? parseTodoContent(content) : []), [content]);
  // chatState 可能因引擎未回结束信号而卡住；对话形态已经收尾时不再显示“进行中”。
  const effectiveRunning = useMemo(
    () => running && !isTurnLikelySettled(messages),
    [running, messages]
  );
  const displayItems = useMemo(
    () => withRunningStatus(items, effectiveRunning),
    [items, effectiveRunning]
  );
  const hideCompleted = useMemo(() => shouldHideCompletedTodo(messages), [messages]);
  const [open, setOpen] = useState(true);

  if (hideCompleted) return null;
  if (displayItems.length === 0) return null;

  const done = displayItems.filter((item) => item.status === 'done').length;
  const active = displayItems.filter((item) => item.status === 'active').length;
  const failed = displayItems.filter((item) => item.status === 'failed').length;
  const pending = displayItems.filter((item) => item.status === 'pending').length;

  return (
    <div className="mx-6 mb-2 shrink-0 overflow-hidden rounded-xl border border-border-primary bg-background-secondary/40">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 py-1.5 text-left transition-colors hover:bg-background-secondary/70"
      >
        <ListTodo className="size-3.5 shrink-0 text-text-secondary" />
        <span className="text-xs font-medium text-text-primary">
          {intl.formatMessage(i18n.title)}
        </span>
        <span className="min-w-0 truncate text-[11px] text-text-tertiary">
          {done} {intl.formatMessage(i18n.done)} · {active} {intl.formatMessage(i18n.active)} ·{' '}
          {failed} {intl.formatMessage(i18n.failed)} · {pending}{' '}
          {intl.formatMessage(i18n.pending)}
        </span>
        <ChevronDown
          className={cn(
            'ml-auto size-3.5 shrink-0 text-text-tertiary transition-transform',
            open && 'rotate-180'
          )}
        />
      </button>

      {open && (
        <div className="max-h-36 space-y-1 overflow-auto px-4 pb-2.5 pt-0.5">
          {displayItems.map((item, index) => {
            const Icon =
              item.status === 'done'
                ? CheckCircle2
                : item.status === 'active'
                  ? Loader2
                  : item.status === 'failed'
                    ? XCircle
                    : Circle;
            return (
              <div key={`${index}-${item.text}`} className="flex items-start gap-2 text-xs">
                <Icon
                  className={cn(
                    'mt-0.5 size-3.5 shrink-0',
                    item.status === 'done'
                      ? 'text-text-success'
                      : item.status === 'active'
                        ? 'animate-spin text-text-info'
                        : item.status === 'failed'
                          ? 'text-text-danger'
                          : 'text-text-tertiary'
                  )}
                />
                <span
                  className={cn(
                    'min-w-0 flex-1 break-words leading-5',
                    item.status === 'done'
                      ? 'text-text-secondary'
                      : item.status === 'active'
                        ? 'font-medium text-text-primary'
                        : item.status === 'failed'
                          ? 'text-text-danger'
                          : 'text-text-secondary'
                  )}
                >
                  {item.text}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
