import { describe, expect, it } from 'vitest';
import type { Message } from '../types/message';
import {
  latestTodoContent,
  latestTodoEntry,
  parseTodoContent,
  shouldHideCompletedTodo,
  withRunningStatus,
} from './TodoPanel';

function todoMessage(name: string, content: string | null): Message {
  return {
    role: 'assistant',
    created: 0,
    metadata: { userVisible: true, agentVisible: true },
    content: [
      {
        type: 'toolRequest',
        id: 'todo-1',
        toolCall: {
          status: 'success',
          value: {
            name,
            arguments: content === null ? {} : { content },
          },
        },
      },
    ],
  } as Message;
}

describe('parseTodoContent', () => {
  it('maps checkboxes and emoji statuses', () => {
    const items = parseTodoContent(
      [
        '# Plan',
        '- [x] finished item',
        '- [~] active item',
        '- [ ] pending item',
        '- [!] failed item',
        '1. numbered pending',
        '✅ emoji done',
        '🔄 emoji active',
        '❌ emoji failed',
      ].join('\n')
    );

    expect(items).toEqual([
      { status: 'done', text: 'finished item' },
      { status: 'active', text: 'active item' },
      { status: 'pending', text: 'pending item' },
      { status: 'failed', text: 'failed item' },
      { status: 'pending', text: 'numbered pending' },
      { status: 'done', text: 'emoji done' },
      { status: 'active', text: 'emoji active' },
      { status: 'failed', text: 'emoji failed' },
    ]);
  });

  it('ignores empty content', () => {
    expect(parseTodoContent('   \n\n')).toEqual([]);
  });
});

describe('latestTodoContent', () => {
  it('returns the newest todo_write content', () => {
    const messages = [
      todoMessage('todo__todo_write', '- [ ] first'),
      todoMessage('developer__shell', 'ignored'),
      todoMessage('todo__todo_write', '- [x] second'),
    ];
    expect(latestTodoContent(messages)).toBe('- [x] second');
  });

  it('returns null when no todo tool was called', () => {
    expect(latestTodoContent([todoMessage('developer__shell', 'x')])).toBeNull();
  });

  it('returns the message index of the newest todo', () => {
    const messages = [
      todoMessage('todo__todo_write', '- [ ] first'),
      todoMessage('developer__shell', 'ignored'),
      todoMessage('todo__todo_write', '- [x] second'),
    ];
    expect(latestTodoEntry(messages)).toEqual({
      content: '- [x] second',
      messageIndex: 2,
    });
  });
});

function textMessage(role: 'user' | 'assistant', text: string): Message {
  return {
    role,
    created: 0,
    metadata: { userVisible: true, agentVisible: true },
    content: [{ type: 'text', text }],
  } as Message;
}

describe('shouldHideCompletedTodo', () => {
  it('hides a fully completed todo after the next user message', () => {
    const messages = [
      todoMessage('todo__todo_write', '- [x] first\n- [x] second'),
      textMessage('assistant', '完成'),
      textMessage('user', '继续下一件事'),
    ];
    expect(shouldHideCompletedTodo(messages)).toBe(true);
  });

  it('keeps the completed todo visible during the final answer', () => {
    const messages = [
      todoMessage('todo__todo_write', '- [x] first\n- [x] second'),
      textMessage('assistant', '完成'),
    ];
    expect(shouldHideCompletedTodo(messages)).toBe(false);
  });

  it('keeps an unfinished todo visible', () => {
    const messages = [
      todoMessage('todo__todo_write', '- [x] first\n- [ ] second'),
      textMessage('assistant', '处理中'),
      textMessage('user', '继续'),
    ];
    expect(shouldHideCompletedTodo(messages)).toBe(false);
  });
});

describe('withRunningStatus', () => {
  it('marks the first unfinished item active while the turn is running', () => {
    const items = parseTodoContent('- first\n- second\n- third');
    expect(withRunningStatus(items, true).map((item) => item.status)).toEqual([
      'active',
      'pending',
      'pending',
    ]);
  });

  it('keeps an explicit active item', () => {
    const items = parseTodoContent('- [x] first\n- [~] second\n- [ ] third');
    expect(withRunningStatus(items, true).map((item) => item.status)).toEqual([
      'done',
      'active',
      'pending',
    ]);
  });

  it('does not invent status when idle', () => {
    const items = parseTodoContent('- first\n- second');
    expect(withRunningStatus(items, false).map((item) => item.status)).toEqual([
      'pending',
      'pending',
    ]);
  });
});
