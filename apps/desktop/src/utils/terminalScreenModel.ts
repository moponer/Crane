import {
  getPendingToolConfirmationIds,
  getTextAndImageContent,
  type Message,
  type ToolRequest,
  type ToolResponse,
} from '../types/message';
import {
  isTurnLikelySettled,
  latestTodoContent,
  parseTodoContent,
  shouldHideCompletedTodo,
  withRunningStatus,
  type TodoStatus,
} from '../components/TodoPanel';

export type TerminalChatRole = 'user' | 'assistant';

export interface TerminalChatEntry {
  id: string;
  role: TerminalChatRole;
  text: string;
}

export type TerminalToolStatus = 'running' | 'done' | 'failed';

export interface TerminalToolRow {
  id: string;
  kind: 'call' | 'cmd' | 'out';
  /** Tool name for call rows, e.g. `shell` or `read_image`. */
  tag?: string;
  text: string;
  status?: TerminalToolStatus;
  /** Tree glyph for output rows (├ / └). */
  branch?: string;
  bright?: boolean;
}

export type TerminalTaskStatus = TodoStatus;

export interface TerminalTaskItem {
  id: string;
  status: TerminalTaskStatus;
  text: string;
}

export interface TerminalModel {
  chat: TerminalChatEntry[];
  tools: TerminalToolRow[];
  tasks: TerminalTaskItem[];
  running: boolean;
}

const MAX_TOOL_OUTPUT_LINES = 2;
const MAX_TOOL_OUTPUT_CHARS = 160;

function unwrapToolCall(toolCall: unknown): { name: string; args: Record<string, unknown> } {
  let raw = toolCall;
  if (raw && typeof raw === 'object' && (raw as { status?: unknown }).status === 'success') {
    raw = (raw as { value?: unknown }).value;
  }
  if (!raw || typeof raw !== 'object') return { name: '', args: {} };
  const call = raw as { name?: unknown; arguments?: unknown };
  const name = typeof call.name === 'string' ? call.name : '';
  let args: Record<string, unknown> = {};
  if (call.arguments && typeof call.arguments === 'object') {
    args = call.arguments as Record<string, unknown>;
  } else if (typeof call.arguments === 'string') {
    try {
      const parsed = JSON.parse(call.arguments);
      if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>;
    } catch {
      // Keep an empty argument map when the payload is not valid JSON.
    }
  }
  return { name, args };
}

function shortToolName(name: string): string {
  const withoutPrefix = name.replace(/^mcp__/, '');
  const parts = withoutPrefix.split('__');
  return parts[parts.length - 1] || name;
}

function summariseTarget(args: Record<string, unknown>): string {
  for (const key of [
    'command',
    'path',
    'file_path',
    'file',
    'query',
    'pattern',
    'url',
    'name',
    'prompt',
    'content',
  ]) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) {
      const firstLine = value.split(/\r?\n/)[0].trim();
      return firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine;
    }
  }
  try {
    const serialized = JSON.stringify(args);
    if (!serialized || serialized === '{}') return '';
    return serialized.length > 120 ? `${serialized.slice(0, 117)}…` : serialized;
  } catch {
    return '';
  }
}

function textFromValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if ('content' in obj) return textFromValue(obj.content);
    if (typeof obj.text === 'string') return obj.text;
  }
  return '';
}

function extractResponse(toolResult: unknown): { ok: boolean; text: string } {
  if (!toolResult || typeof toolResult !== 'object') {
    return { ok: true, text: textFromValue(toolResult) };
  }
  const result = toolResult as Record<string, unknown>;
  const status = typeof result.status === 'string' ? result.status : '';
  let ok = status !== 'error';
  let text = textFromValue(result.value ?? result);
  if (result.error !== undefined) {
    ok = false;
    if (!text) {
      const error = result.error;
      text =
        typeof error === 'string'
          ? error
          : error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
            ? (error as { message: string }).message
            : JSON.stringify(error);
    }
  }
  return { ok, text };
}

function outputRows(
  callId: string,
  text: string,
  ok: boolean
): TerminalToolRow[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_TOOL_OUTPUT_LINES)
    .map((line) =>
      line.length > MAX_TOOL_OUTPUT_CHARS ? `${line.slice(0, MAX_TOOL_OUTPUT_CHARS - 1)}…` : line
    );
  return lines.map((line, index) => ({
    id: `${callId}-out-${index}`,
    kind: 'out' as const,
    text: line,
    branch: index === lines.length - 1 ? '└' : '├',
    bright: !ok,
  }));
}

function buildToolRows(messages: Message[]): TerminalToolRow[] {
  const responses = new Map<string, ToolResponse>();
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'toolResponse') {
        responses.set(block.id, block);
      }
    }
  }

  const rows: TerminalToolRow[] = [];
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type !== 'toolRequest') continue;
      const request = block as ToolRequest & { type: 'toolRequest' };
      const { name, args } = unwrapToolCall(request.toolCall);
      const tag = shortToolName(name);
      const target = summariseTarget(args);
      const response = responses.get(request.id);
      const isCommand =
        typeof args.command === 'string' || /shell|bash|terminal|exec|command/i.test(name);

      let status: TerminalToolStatus = 'running';
      if (response) {
        const extracted = extractResponse(response.toolResult);
        const ok = extracted.ok;
        status = ok ? 'done' : 'failed';
        rows.push({
          id: request.id,
          kind: isCommand ? 'cmd' : 'call',
          tag: isCommand ? undefined : tag,
          text: target,
          status,
        });
        rows.push(...outputRows(request.id, extracted.text, ok));
      } else {
        rows.push({
          id: request.id,
          kind: isCommand ? 'cmd' : 'call',
          tag: isCommand ? undefined : tag,
          text: target,
          status,
        });
      }
    }
  }
  return rows;
}

function buildChatEntries(messages: Message[]): TerminalChatEntry[] {
  const entries: TerminalChatEntry[] = [];
  messages.forEach((message, index) => {
    if (message.metadata?.userVisible === false) return;
    const { textContent, imagePaths } = getTextAndImageContent(message);
    let text = textContent.trim();
    if (imagePaths.length > 0) {
      text = text ? `${text}\n[${imagePaths.length} image]` : `[${imagePaths.length} image]`;
    }
    if (!text) return;
    entries.push({
      id: message.id ?? `msg-${index}`,
      role: message.role === 'user' ? 'user' : 'assistant',
      text,
    });
  });
  return entries;
}

function buildTasks(messages: Message[], running: boolean): TerminalTaskItem[] {
  const content = latestTodoContent(messages);
  if (!content) return [];
  if (shouldHideCompletedTodo(messages)) return [];
  const effectiveRunning = running && !isTurnLikelySettled(messages);
  const items = withRunningStatus(parseTodoContent(content), effectiveRunning);
  return items.map((item, index) => ({
    id: `task-${index}`,
    status: item.status,
    text: item.text,
  }));
}

/** True when the conversation needs the normal message list (inline approvals). */
export function hasPendingInteraction(messages: Message[]): boolean {
  if (getPendingToolConfirmationIds(messages).size > 0) return true;
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'actionRequired' && block.data.actionType === 'elicitation') {
        const data = block.data as typeof block.data & {
          isSubmitted?: boolean;
          isCancelled?: boolean;
        };
        if (!data.isSubmitted && !data.isCancelled) return true;
      }
    }
  }
  return false;
}

export function buildTerminalModel(messages: Message[], running: boolean): TerminalModel {
  return {
    chat: buildChatEntries(messages).slice(-150),
    tools: buildToolRows(messages).slice(-120),
    tasks: buildTasks(messages, running),
    running,
  };
}
