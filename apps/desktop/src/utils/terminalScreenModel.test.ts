import { describe, expect, it } from 'vitest';
import type { Message } from '../types/message';
import { buildTerminalModel, hasPendingInteraction } from './terminalScreenModel';

function msg(role: Message['role'], content: Message['content'], id = String(Math.random())): Message {
  return {
    id,
    role,
    content,
    created: 0,
    metadata: { agentVisible: true, userVisible: true },
  };
}

function userText(text: string, id?: string): Message {
  return msg('user', [{ type: 'text', text }], id);
}

function assistantText(text: string, id?: string): Message {
  return msg('assistant', [{ type: 'text', text }], id);
}

function toolRequest(
  id: string,
  name: string,
  args: Record<string, unknown>
): Message['content'][number] {
  return { type: 'toolRequest', id, toolCall: { name, arguments: args } };
}

function toolResponse(id: string, text: string, status = 'success'): Message['content'][number] {
  return {
    type: 'toolResponse',
    id,
    toolResult:
      status === 'success'
        ? { status: 'success', value: { resultType: 'complete', content: [{ type: 'text', text }] } }
        : { status: 'error', error: { message: text } },
  };
}

describe('buildTerminalModel', () => {
  it('collects user and assistant text while skipping empty or hidden messages', () => {
    const hidden = { ...assistantText('hidden', 'h'), metadata: { agentVisible: true, userVisible: false } };
    const model = buildTerminalModel(
      [userText('你好', 'u1'), assistantText('', 'a0'), hidden, assistantText('在的', 'a1')],
      false
    );
    expect(model.chat).toEqual([
      { id: 'u1', role: 'user', text: '你好' },
      { id: 'a1', role: 'assistant', text: '在的' },
    ]);
  });

  it('turns shell requests into command rows with output lines', () => {
    const model = buildTerminalModel(
      [
        msg('assistant', [toolRequest('call-1', 'developer__shell', { command: 'ls -la' })], 'a1'),
        msg('user', [toolResponse('call-1', 'src\nextensions\nengine\npatches')], 'u2'),
      ],
      false
    );
    expect(model.tools).toEqual([
      { id: 'call-1', kind: 'cmd', tag: undefined, text: 'ls -la', status: 'done' },
      { id: 'call-1-out-0', kind: 'out', text: 'src', branch: '├', bright: false },
      { id: 'call-1-out-1', kind: 'out', text: 'extensions', branch: '└', bright: false },
    ]);
  });

  it('marks unanswered tools as running and failed responses brightly', () => {
    const running = buildTerminalModel(
      [msg('assistant', [toolRequest('r1', 'read_image', { path: 'shot.png' })], 'a1')],
      true
    );
    expect(running.tools[0]).toMatchObject({
      kind: 'call',
      tag: 'read_image',
      text: 'shot.png',
      status: 'running',
    });

    const failed = buildTerminalModel(
      [
        msg('assistant', [toolRequest('f1', 'fs.read', { path: 'missing.ts' })], 'a1'),
        msg('user', [toolResponse('f1', 'ENOENT: no such file', 'error')], 'u2'),
      ],
      false
    );
    expect(failed.tools[0]).toMatchObject({ status: 'failed' });
    expect(failed.tools[1]).toMatchObject({ kind: 'out', bright: true, text: 'ENOENT: no such file' });
  });

  it('derives tasks from the latest todo_write call', () => {
    const todo = msg(
      'assistant',
      [
        toolRequest('todo-1', 'todo_write', {
          content: '- [x] 梳理结构\n- [~] 接入终端屏\n- [ ] 检查主题',
        }),
      ],
      'a1'
    );
    const model = buildTerminalModel([userText('开始'), todo], true);
    expect(model.tasks).toEqual([
      { id: 'task-0', status: 'done', text: '梳理结构' },
      { id: 'task-1', status: 'active', text: '接入终端屏' },
      { id: 'task-2', status: 'pending', text: '检查主题' },
    ]);
  });
});

describe('hasPendingInteraction', () => {
  it('is true while a tool confirmation has no response yet', () => {
    const messages = [
      msg('assistant', [
        { type: 'toolConfirmationRequest', id: 'c1', toolName: 'shell', arguments: {} },
      ]),
    ];
    expect(hasPendingInteraction(messages)).toBe(true);
  });

  it('is false once the confirmation is answered', () => {
    const messages = [
      msg('assistant', [
        { type: 'toolConfirmationRequest', id: 'c1', toolName: 'shell', arguments: {} },
      ]),
      msg('user', [toolResponse('c1', 'approved')]),
    ];
    expect(hasPendingInteraction(messages)).toBe(false);
  });

  it('is true for an unanswered elicitation request', () => {
    const messages = [
      msg('assistant', [
        {
          type: 'actionRequired',
          data: { actionType: 'elicitation', id: 'e1', message: 'Pick one', requested_schema: {} },
        },
      ]),
    ];
    expect(hasPendingInteraction(messages)).toBe(true);
  });
});
