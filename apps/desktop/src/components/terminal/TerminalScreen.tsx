import { useEffect, useMemo, useRef } from 'react';
import { defineMessages, useIntl } from '../../i18n';
import type { Message } from '../../types/message';
import MarkdownContent from '../MarkdownContent';
import { buildTerminalModel } from '../../utils/terminalScreenModel';

const i18n = defineMessages({
  ariaLabel: {
    id: 'terminalScreen.ariaLabel',
    defaultMessage: 'Terminal screen conversation',
  },
  chat: { id: 'terminalScreen.chat', defaultMessage: 'CHAT' },
  tools: { id: 'terminalScreen.tools', defaultMessage: 'TOOLS' },
  tasks: { id: 'terminalScreen.tasks', defaultMessage: 'TASKS' },
  user: { id: 'terminalScreen.user', defaultMessage: 'USER' },
  assistant: { id: 'terminalScreen.assistant', defaultMessage: 'CRANE' },
  lines: { id: 'terminalScreen.lines', defaultMessage: '{count} LINES' },
  calls: { id: 'terminalScreen.calls', defaultMessage: '{count} CALLS' },
  creatingTasks: {
    id: 'terminalScreen.creatingTasks',
    defaultMessage: 'Creating task list…',
  },
  noTasks: { id: 'terminalScreen.noTasks', defaultMessage: 'No tasks yet' },
});

const TASK_GLYPH: Record<string, string> = {
  done: '✓',
  active: '◐',
  failed: '✕',
  pending: '○',
};

export default function TerminalScreen({
  messages,
  running,
  closing = false,
}: {
  messages: Message[];
  running: boolean;
  closing?: boolean;
}) {
  const intl = useIntl();
  const model = useMemo(() => buildTerminalModel(messages, running), [messages, running]);
  const chatRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const tasksRef = useRef<HTMLDivElement>(null);

  const chatKey = model.chat.length ? `${model.chat.length}:${model.chat[model.chat.length - 1].text.length}` : '0';
  const toolsKey = model.tools.length ? `${model.tools.length}:${model.tools[model.tools.length - 1].text.length}` : '0';

  useEffect(() => {
    const pane = chatRef.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [chatKey]);

  useEffect(() => {
    const pane = toolsRef.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [toolsKey]);

  const taskKey = model.tasks.map((task) => `${task.id}:${task.status}`).join('|');

  useEffect(() => {
    const pane = tasksRef.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [taskKey]);

  const lastChat = model.chat[model.chat.length - 1];
  const streamingChat = running && (!lastChat || lastChat.role === 'assistant');
  const toolRunning = model.tools.some((row) => row.status === 'running');
  const doneTasks = model.tasks.filter((task) => task.status === 'done').length;
  const totalTasks = model.tasks.length;
  const progress = totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 0;

  return (
    <div className={`terminal-screen${closing ? ' ts-closing' : ''}`}>
      <div className="ts-bloom" aria-hidden="true" />
      <aside className="ts-screen" aria-label={intl.formatMessage(i18n.ariaLabel)}>
        <span className="ts-sheen" aria-hidden="true" />
        <header className="ts-head">
          <div className="ts-id">
            <span className="ts-led" aria-hidden="true" />
            CRANE // TERMINAL
          </div>
          <span className="ts-stamp">
            <span className="ts-blip" aria-hidden="true" />
            TTY·01
          </span>
        </header>

        <div className="ts-body">
          <section className="ts-pane ts-pane--chat">
            <div className={`ts-pane-head${streamingChat ? ' ts-live' : ''}`}>
              <span className="ts-pane-title">
                <span className="ts-bars" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                {intl.formatMessage(i18n.chat)}
              </span>
              <span className="ts-count">
                {model.chat.length
                  ? intl.formatMessage(i18n.lines, { count: model.chat.length })
                  : ''}
              </span>
            </div>
            <div className="ts-pane-body" ref={chatRef} role="log" aria-live="polite">
              {model.chat.map((entry, index) => {
                const showCursor = streamingChat && index === model.chat.length - 1;
                return (
                  <div key={entry.id} className={`ts-msg ts-msg--${entry.role}`}>
                    <div className="ts-msg-meta">
                      <span className="ts-dot" />
                      {intl.formatMessage(entry.role === 'user' ? i18n.user : i18n.assistant)}
                    </div>
                    <div
                      className={`ts-msg-text${entry.role === 'assistant' ? ' ts-markdown' : ''}`}
                    >
                      {entry.role === 'assistant' ? (
                        <>
                          <MarkdownContent content={entry.text} />
                          {showCursor && <span className="ts-cursor" />}
                        </>
                      ) : (
                        <>
                          {entry.text}
                          {showCursor && <span className="ts-cursor" />}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
              {model.chat.length === 0 && (
                <div className="ts-msg ts-msg--assistant">
                  <div className="ts-msg-text">
                    <span className="ts-cursor" />
                  </div>
                </div>
              )}
            </div>
          </section>

          <div className="ts-pane ts-pane--right">
            <section className="ts-pane ts-pane--tools">
              <div className={`ts-pane-head${toolRunning || running ? ' ts-live' : ''}`}>
                <span className="ts-pane-title">
                  <span className="ts-bars" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  {intl.formatMessage(i18n.tools)}
                </span>
                <span className="ts-count">
                  {model.tools.length
                    ? intl.formatMessage(i18n.calls, {
                        count: model.tools.filter((row) => row.kind !== 'out').length,
                      })
                    : ''}
                </span>
              </div>
              <div className="ts-pane-body" ref={toolsRef} role="log" aria-live="polite">
                {model.tools.map((row) => {
                  if (row.kind === 'out') {
                    return (
                      <div
                        key={row.id}
                        className={`ts-trow ts-trow--out${row.bright ? ' ts-bright' : ''}`}
                      >
                        <span className="ts-glyph">{row.branch ?? '└'}</span>
                        <span className="ts-trow-text">{row.text}</span>
                      </div>
                    );
                  }
                  const glyph =
                    row.status === 'failed' ? '✗' : row.status === 'done' ? '✓' : '▸';
                  const statusClass =
                    row.status === 'failed'
                      ? ' ts-failed'
                      : row.status === 'done'
                        ? ' ts-done'
                        : ' ts-running';
                  return (
                    <div
                      key={row.id}
                      className={`ts-trow ts-trow--${row.kind}${statusClass}`}
                    >
                      <span className="ts-glyph">{glyph}</span>
                      {row.kind === 'call' && row.tag && (
                        <span className="ts-tag">{row.tag}</span>
                      )}
                      <span className="ts-trow-text">
                        {row.kind === 'cmd' && <span className="ts-dollar">$</span>}
                        {row.text}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="ts-pane ts-pane--tasks">
              <div className="ts-pane-head">
                <span className="ts-pane-title">
                  <span className="ts-bars" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  {intl.formatMessage(i18n.tasks)}
                </span>
                <span className="ts-count">
                  {totalTasks ? `${doneTasks}/${totalTasks}` : ''}
                </span>
              </div>
              <div
                className="ts-task-progress"
                aria-hidden="true"
                style={{ opacity: totalTasks ? 1 : 0 }}
              >
                <i style={{ width: `${progress}%` }} />
              </div>
              <div className="ts-pane-body" ref={tasksRef} aria-live="polite">
                {totalTasks === 0 ? (
                  <p className="ts-task-empty">
                    {intl.formatMessage(running ? i18n.creatingTasks : i18n.noTasks)}
                    <span className="ts-cursor" />
                  </p>
                ) : (
                  model.tasks.map((task, index) => (
                    <div key={task.id} className={`ts-task ts-${task.status}`}>
                      <span className="ts-idx">{String(index + 1).padStart(2, '0')}</span>
                      <span className="ts-mark">{TASK_GLYPH[task.status] ?? '○'}</span>
                      <span>{task.text}</span>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </div>
      </aside>
    </div>
  );
}
