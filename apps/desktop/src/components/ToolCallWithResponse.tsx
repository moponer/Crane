import { AppEvents } from '../constants/events';
import { ToolIconWithStatus, ToolCallStatus } from './ToolCallStatusIndicator';
import { getToolCallIcon } from '../utils/toolIconMapping';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ToolCallArguments, ToolCallArgumentValue } from './ToolCallArguments';
import { FileChangeCard, extractEditChange } from './ui/file-change';
import { CommandOutput } from './ui/command-output';
import { GrepOutput } from './ui/grep-output';
import MarkdownContent from './MarkdownContent';
import {
  ToolRequestMessageContent,
  ToolResponseMessageContent,
  NotificationEvent,
  LiveOutputNotificationParams,
  ToolConfirmationData,
} from '../types/message';
import { cn, snakeToTitleCase } from '../utils';
import { ChevronRight, ExternalLink, ShieldAlert } from 'lucide-react';
import { TooltipWrapper } from './settings/providers/subcomponents/buttons/TooltipWrapper';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ContentBlock } from '../types/message';

import McpAppRenderer from './McpApps/McpAppRenderer';
import ToolApprovalButtons from './ToolApprovalButtons';
import { defineMessages, useIntl } from '../i18n';

type LoadingStatus = 'loading' | 'success' | 'error';

const i18n = defineMessages({
  viewSubagentSession: {
    id: 'toolCallWithResponse.viewSubagentSession',
    defaultMessage: 'View subagent session',
  },
  toolDetails: {
    id: 'toolCallWithResponse.toolDetails',
    defaultMessage: 'Tool Details',
  },
  noOutput: {
    id: 'toolCallWithResponse.noOutput',
    defaultMessage: 'No output',
  },
  actionShell: {
    id: 'toolCallWithResponse.actionShell',
    defaultMessage: 'Run command',
  },
  actionEdit: {
    id: 'toolCallWithResponse.actionEdit',
    defaultMessage: 'Edit',
  },
  actionWrite: {
    id: 'toolCallWithResponse.actionWrite',
    defaultMessage: 'Write',
  },
  actionRead: {
    id: 'toolCallWithResponse.actionRead',
    defaultMessage: 'Read',
  },
  actionSearch: {
    id: 'toolCallWithResponse.actionSearch',
    defaultMessage: 'Search',
  },
  actionViewImage: {
    id: 'toolCallWithResponse.actionViewImage',
    defaultMessage: 'View image',
  },
  fileFallback: {
    id: 'toolCallWithResponse.fileFallback',
    defaultMessage: 'file',
  },
  code: {
    id: 'toolCallWithResponse.code',
    defaultMessage: 'Code',
  },
  output: {
    id: 'toolCallWithResponse.output',
    defaultMessage: 'Output',
  },
  toolResultAlt: {
    id: 'toolCallWithResponse.toolResultAlt',
    defaultMessage: 'Tool result',
  },
  activityCount: {
    id: 'toolCallWithResponse.activityCount',
    defaultMessage: 'Activity ({count})',
  },
  logs: {
    id: 'toolCallWithResponse.logs',
    defaultMessage: 'Logs',
  },
  loadingSpinner: {
    id: 'toolCallWithResponse.loadingSpinner',
    defaultMessage: 'Loading spinner',
  },
  approvalRequired: {
    id: 'toolCallWithResponse.approvalRequired',
    defaultMessage: 'Approval required',
  },
});

interface ToolGraphNode {
  tool: string;
  description: string;
  depends_on: number[];
}

type UiMeta = {
  ui?: {
    resourceUri?: string;
  };
  extensionName?: string;
  toolName?: string;
  toolNameIsActual?: boolean;
  subagent_session_id?: string;
};

type ToolResultValue = {
  content: ContentBlock[];
  structuredContent?: unknown;
  isError: boolean;
  _meta?: UiMeta;
};

type ToolResultWithMeta = {
  status?: string;
  value?: ToolResultValue & {
    _meta?: UiMeta;
  };
};

type ToolRequestWithMeta = ToolRequestMessageContent & {
  _meta?: UiMeta;
  toolCall: {
    status: 'success';
    value: {
      name: string;
      arguments?: Record<string, unknown>;
    };
  };
};

interface ToolCallWithResponseProps {
  sessionId?: string;
  isCancelledMessage: boolean;
  toolRequest: ToolRequestMessageContent;
  toolResponse?: ToolResponseMessageContent;
  notifications?: NotificationEvent[];
  isStreamingMessage?: boolean;
  isPendingApproval: boolean;
  append?: (value: string) => void;
  confirmationContent?: ToolConfirmationData;
  isApprovalClicked?: boolean;
}

function getSubagentSessionId(
  toolResponse?: ToolResponseMessageContent,
  notifications?: NotificationEvent[]
): string | null {
  const result = toolResponse?.toolResult as ToolResultWithMeta | undefined;
  const sessionId =
    result?.status === 'success' && typeof result.value?._meta?.subagent_session_id === 'string'
      ? result.value._meta.subagent_session_id
      : undefined;
  if (typeof sessionId === 'string') return sessionId;

  // Fallback: extract from subagent notifications (e.g. when delegate was cancelled mid-stream)
  if (notifications) {
    for (const n of notifications) {
      const message = n.message as { method?: string; params?: Record<string, unknown> };
      if (message.method !== 'notifications/message') continue;
      const data = message.params?.data;
      if (data && typeof data === 'object' && 'type' in data && 'subagent_id' in data) {
        const record = data as Record<string, unknown>;
        if (record.type === 'subagent_tool_request' && typeof record.subagent_id === 'string') {
          return record.subagent_id;
        }
      }
    }
  }

  return null;
}

function getToolResultContent(toolResult: Record<string, unknown>): ContentBlock[] {
  if (toolResult.status === 'error') {
    return typeof toolResult.error === 'string' ? [{ type: 'text', text: toolResult.error }] : [];
  }
  if (toolResult.status !== 'success') {
    return [];
  }
  const value = toolResult.value as ToolResultValue | undefined;
  // Guard the engine-serialized shape: a malformed payload must not crash the
  // whole chat view (there is only one app-level ErrorBoundary).
  return Array.isArray(value?.content)
    ? value.content.filter((item) => {
        const annotations = (item as { annotations?: { audience?: string[] } }).annotations;
        return !annotations?.audience || annotations.audience.includes('user');
      })
    : [];
}

interface McpAppWrapperProps {
  toolRequest: ToolRequestMessageContent;
  toolResponse?: ToolResponseMessageContent;
  sessionId: string;
  append?: (value: string) => void;
}

export function resolveMcpAppMetadata(
  responseMeta: UiMeta | undefined
): { resourceUri: string; extensionName: string; toolName: string } | null {
  const resourceUri = responseMeta?.ui?.resourceUri;
  const extensionName = responseMeta?.extensionName;
  const toolName = responseMeta?.toolName;
  if (resourceUri && extensionName && toolName) {
    const legacyPrefix = `${extensionName}__`;
    const actualToolName = responseMeta.toolNameIsActual
      ? toolName
      : toolName.startsWith(legacyPrefix)
        ? toolName.slice(legacyPrefix.length)
        : toolName;
    if (actualToolName) {
      return { resourceUri, extensionName, toolName: actualToolName };
    }
  }

  return null;
}

function McpAppWrapper({
  toolRequest,
  toolResponse,
  sessionId,
  append,
}: McpAppWrapperProps): React.ReactNode {
  const requestWithMeta = toolRequest as ToolRequestWithMeta;
  const resultWithMeta = toolResponse?.toolResult as ToolResultWithMeta | undefined;
  const responseMeta =
    resultWithMeta?.status === 'success' && resultWithMeta.value
      ? resultWithMeta.value._meta
      : undefined;
  const appMetadata = resolveMcpAppMetadata(responseMeta);

  const toolArguments =
    requestWithMeta.toolCall.status === 'success'
      ? requestWithMeta.toolCall.value.arguments
      : undefined;

  const toolInput = { arguments: toolArguments || {} };

  const toolResult =
    resultWithMeta?.status === 'success' && resultWithMeta.value
      ? (resultWithMeta.value as unknown as CallToolResult)
      : undefined;

  if (!appMetadata) return null;
  if (requestWithMeta.toolCall.status !== 'success') return null;

  const { resourceUri, extensionName, toolName } = appMetadata;

  return (
    <div className="mt-3">
      <McpAppRenderer
        resourceUri={resourceUri}
        toolInput={toolInput}
        toolResult={toolResult}
        extensionName={extensionName}
        toolName={toolName}
        sessionId={sessionId}
        append={append}
      />
    </div>
  );
}

export default function ToolCallWithResponse({
  sessionId,
  isCancelledMessage,
  toolRequest,
  toolResponse,
  notifications,
  isStreamingMessage,
  isPendingApproval,
  append,
  confirmationContent,
  isApprovalClicked,
}: ToolCallWithResponseProps) {
  const intl = useIntl();
  // Handle both the wrapped ToolResult format and the unwrapped format
  // The server serializes ToolResult<T> as { status: "success", value: T } or { status: "error", error: string }
  const toolCallData = toolRequest.toolCall as Record<string, unknown> | undefined;
  const unwrapped =
    toolCallData?.status === 'success'
      ? (toolCallData.value as Record<string, unknown> | undefined)
      : toolCallData;
  const toolCall: { name: string; arguments: Record<string, unknown> } | undefined =
    unwrapped && typeof unwrapped.name === 'string'
      ? {
          name: unwrapped.name,
          arguments:
            typeof unwrapped.arguments === 'object' && unwrapped.arguments !== null
              ? (unwrapped.arguments as Record<string, unknown>)
              : {},
        }
      : undefined;

  if (!toolCall) {
    return null;
  }

  const resultWithMeta = toolResponse?.toolResult as ToolResultWithMeta | undefined;
  const hasMcpAppResourceURI = Boolean(resultWithMeta?.value?._meta?.ui?.resourceUri);

  const shouldShowMcpContent = !isPendingApproval;

  const showInlineApproval = isPendingApproval && confirmationContent && sessionId;

  return (
    <>
      <div
        className={cn(
          'w-full text-sm font-sans',
          // 折叠态保持透明：颜色只留给展开后的内容卡片。
          showInlineApproval &&
            'overflow-hidden rounded-xl border border-border-warning/70 bg-background-primary shadow-sm'
        )}
      >
        <ToolCallView
          {...{
            isCancelledMessage,
            toolCall,
            toolResponse,
            notifications,
            isStreamingMessage,
          }}
        />
        {/* Inline approval UI */}
        {showInlineApproval && (
          <div className="border-t border-border-warning/50 bg-background-warning/5 px-4 pb-3 pt-3">
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-text-warning" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-text-warning">
                  {intl.formatMessage(i18n.approvalRequired)}
                </p>
                {confirmationContent.prompt && (
                  <p className="mt-0.5 text-xs text-text-secondary">{confirmationContent.prompt}</p>
                )}
              </div>
            </div>
            <ToolApprovalButtons
              data={{
                generation: confirmationContent.generation,
                id: confirmationContent.id,
                toolName: confirmationContent.toolName,
                prompt: confirmationContent.prompt ?? undefined,
                sessionId,
                isClicked: isApprovalClicked,
              }}
            />
          </div>
        )}
      </div>

      {/* MCP App */}
      {shouldShowMcpContent && hasMcpAppResourceURI && sessionId && (
        <McpAppWrapper
          toolRequest={toolRequest}
          toolResponse={toolResponse}
          sessionId={sessionId}
          append={append}
        />
      )}
    </>
  );
}

interface ToolCallExpandableProps {
  label: string | React.ReactNode;
  isStartExpanded: boolean;
  isForceExpand?: boolean;
  children: React.ReactNode;
}

function ToolCallExpandable({
  label,
  isStartExpanded,
  isForceExpand,
  children,
}: ToolCallExpandableProps) {
  const [isExpandedState, setIsExpanded] = React.useState<boolean | null>(null);
  const isExpanded = isExpandedState === null ? isStartExpanded : isExpandedState;
  const toggleExpand = () => setIsExpanded(!isExpanded);
  React.useEffect(() => {
    if (isForceExpand) setIsExpanded(true);
  }, [isForceExpand]);

  return (
    <div className={cn(isExpanded && 'tool-call-expanded mb-1 rounded-xl bg-background-tertiary')}>
      <button
        type="button"
        onClick={toggleExpand}
        className="group flex w-full items-center justify-between gap-2 rounded-lg px-3 py-1 text-left text-sm transition-colors hover:bg-background-secondary/60"
      >
        <span className="flex min-w-0 flex-1 items-center font-sans text-sm truncate">{label}</span>
        <ChevronRight
          className={cn(
            'size-4 shrink-0 opacity-70 transition-transform group-hover:opacity-100',
            isExpanded && 'rotate-90'
          )}
        />
      </button>
      {isExpanded && <div className="pt-1">{children}</div>}
    </div>
  );
}

interface ToolCallViewProps {
  isCancelledMessage: boolean;
  toolCall: {
    name: string;
    arguments: Record<string, unknown>;
  };
  toolResponse?: ToolResponseMessageContent;
  notifications?: NotificationEvent[];
  isStreamingMessage?: boolean;
}

interface Progress {
  progress: number;
  progressToken: string;
  total?: number;
  message?: string;
}

interface SubagentToolRequestData {
  type: 'subagent_tool_request';
  subagent_id: string;
  tool_call: {
    name: string;
    arguments?: { tool_graph?: ToolGraphNode[] };
  };
}

const isSubagentToolRequestData = (data: unknown): data is SubagentToolRequestData => {
  if (!data || typeof data !== 'object') {
    return false;
  }
  const record = data as Record<string, unknown>;
  if (record.type !== 'subagent_tool_request') {
    return false;
  }
  if (typeof record.subagent_id !== 'string') {
    return false;
  }
  if (!record.tool_call || typeof record.tool_call !== 'object') {
    return false;
  }
  const toolCall = record.tool_call as Record<string, unknown>;
  return typeof toolCall.name === 'string';
};

const formatSubagentToolCall = (data: SubagentToolRequestData): string => {
  const subagentId = data.subagent_id;
  const toolCall = data.tool_call;
  const toolCallName = toolCall.name;

  const shortId = subagentId?.split('_').pop() || subagentId;

  const parts = toolCallName.split('__').reverse();
  const toolName = parts[0] || 'unknown';
  const extensionName = parts.slice(1).reverse().join('__') || '';
  const toolGraph = toolCall.arguments?.tool_graph;

  if (
    ['execute_javascript', 'execute_typescript'].includes(toolName) &&
    toolGraph &&
    toolGraph.length > 0
  ) {
    const plural = toolGraph.length === 1 ? '' : 's';
    const header = `[subagent:${shortId}] ${toolGraph.length} tool call${plural} | ${toolName}`;
    const lines = toolGraph.map((node, idx) => {
      const deps =
        node.depends_on && node.depends_on.length > 0
          ? ` (uses ${node.depends_on.map((d) => d + 1).join(', ')})`
          : '';
      return `  ${idx + 1}. ${node.tool}: ${node.description}${deps}`;
    });
    return [header, ...lines].join('\n');
  }

  return extensionName
    ? `[subagent:${shortId}] ${toolName} | ${extensionName}`
    : `[subagent:${shortId}] ${toolName}`;
};

const logToString = (logMessage: NotificationEvent) => {
  const message = logMessage.message as { method: string; params: unknown };
  const params = message.params as Record<string, unknown>;

  if (
    params &&
    params.data &&
    typeof params.data === 'object' &&
    'type' in params.data &&
    params.data.type === 'subagent_tool_request'
  ) {
    if (isSubagentToolRequestData(params.data)) {
      return formatSubagentToolCall(params.data);
    }
  }

  // Special case for the developer system shell logs
  if (
    params &&
    params.data &&
    typeof params.data === 'object' &&
    'output' in params.data &&
    'stream' in params.data
  ) {
    return `[${params.data.stream}] ${params.data.output}`;
  }

  return typeof params.data === 'string' ? params.data : JSON.stringify(params.data);
};

const notificationToProgress = (notification: NotificationEvent): Progress => {
  const message = notification.message as { method: string; params: unknown };
  const params = message.params as Partial<Progress> | undefined;
  if (typeof params?.progress !== 'number' || typeof params.progressToken !== 'string') {
    return { progress: 0, progressToken: '' };
  }
  return {
    progress: params.progress,
    progressToken: params.progressToken,
    ...(typeof params.total === 'number' && { total: params.total }),
    ...(typeof params.message === 'string' && { message: params.message }),
  };
};

const liveOutputToString = (notifications: NotificationEvent[] | undefined): string =>
  notifications
    ?.filter((notification) => {
      const message = notification.message as { method?: string };
      return message.method === 'goose/live_output';
    })
    .flatMap((notification) => {
      const message = notification.message as { params?: LiveOutputNotificationParams };
      return message.params?.chunks.map((chunk) => chunk.output) ?? [];
    })
    .join('') ?? '';

type ToolTone = 'info' | 'warning' | 'success' | 'neutral';

const TOOL_TONES: Record<ToolTone, { icon: string; tab: string }> = {
  info: {
    icon: 'bg-background-info/10 text-text-info',
    tab: 'bg-background-info/10 text-text-info',
  },
  warning: {
    icon: 'bg-background-warning/10 text-text-warning',
    tab: 'bg-background-warning/10 text-text-warning',
  },
  success: {
    icon: 'bg-background-success/10 text-text-success',
    tab: 'bg-background-success/10 text-text-success',
  },
  neutral: {
    icon: 'bg-background-secondary text-text-secondary',
    tab: 'bg-background-secondary text-text-primary',
  },
};

function toolTone(name: string): ToolTone {
  const normalized = name.toLowerCase();
  if (normalized.includes('shell') || normalized.includes('terminal')) return 'info';
  if (
    normalized.includes('edit') ||
    normalized.includes('write') ||
    normalized.includes('create_file') ||
    normalized.includes('update_file') ||
    normalized.includes('execute_') ||
    normalized.includes('code_execution')
  ) {
    return 'warning';
  }
  if (normalized.includes('memory')) return 'success';
  if (
    normalized.includes('read') ||
    normalized.includes('grep') ||
    normalized.includes('search') ||
    normalized.includes('tree')
  ) {
    return 'info';
  }
  return 'neutral';
}

function fileKind(path: string | undefined): string {
  const name = path?.split(/[\\/]/).pop() ?? '';
  const extension = name.includes('.') ? name.split('.').pop() : '';
  return extension ? extension.toUpperCase() : '';
}

const MAX_TITLE_VALUE_LENGTH = 60;

// Helper function to extract toolcall name
const getToolName = (toolCallName: string): string => {
  const lastIndex = toolCallName.lastIndexOf('__');
  if (lastIndex === -1) return toolCallName;

  return toolCallName.substring(lastIndex + 2);
};

// Helper function to extract extension name for tooltip
const getExtensionTooltip = (toolCallName: string): string | null => {
  const lastIndex = toolCallName.lastIndexOf('__');
  if (lastIndex === -1) return null;

  const extensionName = toolCallName.substring(0, lastIndex);
  if (!extensionName) return null;

  return `${extensionName} extension`;
};

// responseStyle 对所有工具调用都相同：模块级缓存 + 共享订阅，避免每个历史
// 工具调用实例在挂载时各发一次 IPC。
let responseStyleCache: string | null = null;
const responseStyleListeners = new Set<(value: string) => void>();

function requestResponseStyle() {
  window.electron.getSetting('responseStyle').then((value) => {
    responseStyleCache = value;
    responseStyleListeners.forEach((listener) => listener(value));
  });
}

function useResponseStyle(): string {
  const [style, setStyle] = useState<string>(responseStyleCache ?? 'concise');

  useEffect(() => {
    responseStyleListeners.add(setStyle);
    if (responseStyleCache === null) {
      requestResponseStyle();
    } else {
      setStyle(responseStyleCache);
    }
    const handleStyleChange = () => requestResponseStyle();
    window.addEventListener(AppEvents.RESPONSE_STYLE_CHANGED, handleStyleChange);
    return () => {
      responseStyleListeners.delete(setStyle);
      window.removeEventListener(AppEvents.RESPONSE_STYLE_CHANGED, handleStyleChange);
    };
  }, []);

  return style;
}

/** 模块级缓存会跨测试用例残留；测试在每个用例前重置。 */
export function resetResponseStyleCacheForTests() {
  responseStyleCache = null;
}

function ToolCallView({
  isCancelledMessage,
  toolCall,
  toolResponse,
  notifications,
  isStreamingMessage = false,
}: ToolCallViewProps) {
  const intl = useIntl();
  const responseStyle = useResponseStyle();

  const isExpandToolDetails = (() => {
    switch (responseStyle) {
      case 'concise':
        return false;
      case 'detailed':
      default:
        return true;
    }
  })();

  const isToolDetails = toolCall?.arguments && Object.entries(toolCall.arguments).length > 0;

  // Check if streaming has finished but no tool response was received
  // This is a workaround for cases where the backend doesn't send tool responses
  const isStreamingComplete = !isStreamingMessage;
  const shouldShowAsComplete = isStreamingComplete && !toolResponse;
  const toolResult = toolResponse?.toolResult as Record<string, unknown> | undefined;
  const toolResultValue = toolResult?.value as ToolResultValue | undefined;

  const loadingStatus: LoadingStatus = !toolResponse
    ? shouldShowAsComplete
      ? 'success'
      : 'loading'
    : toolResult?.status === 'error' || toolResultValue?.isError
      ? 'error'
      : 'success';

  const toolResults = toolResult ? getToolResultContent(toolResult) : [];
  const liveOutput = toolResponse ? '' : liveOutputToString(notifications);

  const logs = useMemo(
    () =>
      notifications
        ?.filter((notification) => {
          const message = notification.message as { method?: string };
          return message.method === 'notifications/message';
        })
        .map(logToString),
    [notifications]
  );

  const progress = useMemo(() => {
    return notifications
      ?.filter((notification) => {
        const message = notification.message as { method?: string };
        return message.method === 'notifications/progress';
      })
      .map(notificationToProgress)
      .reduce((map, item) => {
        const key = item.progressToken;
        if (!map.has(key)) {
          map.set(key, []);
        }
        map.get(key)!.push(item);
        return map;
      }, new Map<string, Progress[]>());
  }, [notifications]);

  const progressEntries = [...(progress?.values() || [])].map(
    (entries) => entries.sort((a, b) => b.progress - a.progress)[0]
  );

  const isRenderingActivity =
    loadingStatus === 'loading' &&
    (progressEntries.length > 0 || (logs || []).length > 0 || liveOutput.length > 0);

  // Get extension tooltip for the current tool
  const extensionTooltip = getExtensionTooltip(toolCall.name);

  // 返回「动作」与「参数」两段，便于在标题里做层级配色：
  // 动作（如「执行命令」）用主文字色，参数（命令/路径）用更浅的次要色。
  const getToolLabelContent = (): { action: string; detail: string } => {
    const args = (toolCall.arguments ?? {}) as Record<string, ToolCallArgumentValue>;
    const toolDisplayName = snakeToTitleCase(getToolName(toolCall.name));
    const normalizedName = getToolName(toolCall.name).toLowerCase();
    const firstEntry = Object.entries(args)[0];

    const shorten = (value: string | undefined): string => {
      if (!value) return '';
      return value.length > MAX_TITLE_VALUE_LENGTH
        ? `${value.substring(0, MAX_TITLE_VALUE_LENGTH)}…`
        : value;
    };
    const stringArg = (key: string): string | undefined => {
      const value = args[key];
      return typeof value === 'string' ? value : undefined;
    };
    const firstString =
      firstEntry && typeof firstEntry[1] === 'string'
        ? (firstEntry[1] as string)
        : undefined;
    const command = stringArg('command') ?? stringArg('cmd') ?? firstString;
    const path = stringArg('path') ?? stringArg('file_path') ?? firstString;

    const withKind = (
      action: string,
      target: string | undefined,
      kind: string
    ): { action: string; detail: string } => ({
      action,
      detail: [kind, shorten(target)].filter(Boolean).join(' '),
    });

    if (normalizedName.includes('shell') || normalizedName.includes('terminal')) {
      return withKind(intl.formatMessage(i18n.actionShell), command, '');
    }
    if (normalizedName === 'write' || normalizedName.includes('create_file')) {
      return withKind(
        intl.formatMessage(i18n.actionWrite),
        path,
        fileKind(path) || intl.formatMessage(i18n.fileFallback)
      );
    }
    if (normalizedName === 'edit' || normalizedName.includes('update_file')) {
      return withKind(
        intl.formatMessage(i18n.actionEdit),
        path,
        fileKind(path) || intl.formatMessage(i18n.fileFallback)
      );
    }
    if (normalizedName === 'read' || normalizedName.includes('read_file')) {
      return withKind(
        intl.formatMessage(i18n.actionRead),
        path,
        fileKind(path) || intl.formatMessage(i18n.fileFallback)
      );
    }
    if (normalizedName.includes('grep') || normalizedName.includes('search')) {
      return withKind(
        intl.formatMessage(i18n.actionSearch),
        stringArg('pattern') ?? stringArg('query') ?? firstString,
        ''
      );
    }
    if (normalizedName.includes('read_image')) {
      return withKind(intl.formatMessage(i18n.actionViewImage), path, '');
    }

    if (!firstEntry) {
      return { action: toolDisplayName, detail: '' };
    }

    // 兜底分支：只取首行的首个片段，避免把 todo 清单这类多行内容整段塞进标题。
    // 例：content 为 "- [x] 完成 A\n- [>] 调研 B" → 标题只显示 "Todo Write 完成 A"。
    const [key, value] = firstEntry;
    const rawValue = typeof value === 'string' ? value : JSON.stringify(value);
    const firstLine = (rawValue.split('\n')[0] ?? '')
      .replace(/^\s*[-*]\s*\[[ xX~>\-.!fF]\]\s*/, '')
      .replace(/^\s*\d+[.)]\s*/, '')
      .replace(/^\s*[-*]\s+/, '')
      .trim();
    const shortValue =
      firstLine.length > MAX_TITLE_VALUE_LENGTH
        ? `${firstLine.substring(0, MAX_TITLE_VALUE_LENGTH)}…`
        : firstLine;

    // 值的语义已经能说明动作时不再重复参数名（content/query/pattern 这类）。
    const redundantKeys = new Set(['content', 'query', 'pattern', 'text', 'prompt']);
    const detail = shortValue
      ? redundantKeys.has(key)
        ? shortValue
        : `${key}: ${shortValue}`
      : '';
    return { action: toolDisplayName, detail };
  };
  // Map LoadingStatus to ToolCallStatus
  const getToolCallStatus = (loadingStatus: LoadingStatus): ToolCallStatus => {
    switch (loadingStatus) {
      case 'success':
        return 'success';
      case 'error':
        return 'error';
      case 'loading':
        return 'loading';
      default:
        return 'pending';
    }
  };

  const toolCallStatus = getToolCallStatus(loadingStatus);
  const tone = TOOL_TONES[toolTone(toolCall.name)];

  // 文件编辑类工具：直接给“文件变更卡片”（类型图标 + 路径 + 增删行数 + 红绿 diff），
  // 不再把 "Edit after: ..." 这种参数截断串当标题。
  const editChange = extractEditChange(toolCall.name, toolCall.arguments);
  if (editChange) {
    const errorText =
      loadingStatus === 'error'
        ? toolResults
            .map((block) =>
              'text' in block && typeof (block as { text?: unknown }).text === 'string'
                ? (block as { text: string }).text
                : ''
            )
            .find((text) => text.trim().length > 0)
        : undefined;
    return (
      <div className="w-full overflow-hidden rounded-lg">
        <FileChangeCard
          path={editChange.path}
          before={editChange.before}
          after={editChange.after}
          defaultExpanded={isExpandToolDetails}
          error={errorText}
          titlePrefix={`${intl.formatMessage(
            toolCall.name.toLowerCase().includes('write') ? i18n.actionWrite : i18n.actionEdit
          )} ${
            fileKind(editChange.path) || intl.formatMessage(i18n.fileFallback)
          }`}
        />
      </div>
    );
  }

  const toolLabelParts = getToolLabelContent();
  const toolLabelText = [toolLabelParts.action, toolLabelParts.detail].filter(Boolean).join(' ');
  const toolLabel = (
    <span
      className={cn(
        'flex items-center gap-2 min-w-0',
        extensionTooltip && 'cursor-pointer hover:opacity-80'
      )}
    >
      <span
        className={cn(
          'grid size-6 shrink-0 place-items-center rounded-md',
          tone.icon
        )}
      >
        <ToolIconWithStatus ToolIcon={getToolCallIcon(toolCall.name)} status={toolCallStatus} />
      </span>
      {/* 截断后仍可悬停看到完整内容；动作与参数分色，形成层级 */}
      <span className="truncate flex-1 min-w-0" title={toolLabelText}>
        <span className="text-text-primary">{toolLabelParts.action}</span>
        {toolLabelParts.detail ? (
          <>
            {' '}
            <span className="text-text-tertiary">{toolLabelParts.detail}</span>
          </>
        ) : null}
      </span>
    </span>
  );
  return (
    <ToolCallExpandable
      isStartExpanded={isRenderingActivity || isExpandToolDetails}
      isForceExpand={false}
      label={
        extensionTooltip ? (
          <TooltipWrapper tooltipContent={extensionTooltip} side="top" align="start">
            {toolLabel}
          </TooltipWrapper>
        ) : (
          toolLabel
        )
      }
    >
      {(() => {
        const code = toolCall.arguments?.code as unknown as string | undefined;
        const toolGraph = toolCall.arguments?.tool_graph as unknown as ToolGraphNode[] | undefined;

        if (
          [
            'execute_javascript',
            'code_execution__execute_javascript',
            'execute_typescript',
            'code_execution__execute_typescript',
          ].includes(toolCall.name) &&
          (typeof code === 'string' || Array.isArray(toolGraph))
        ) {
          return (
            <div className="mx-2 mb-2 mt-1 overflow-hidden rounded-lg">
              <CodeModeView toolGraph={toolGraph} code={code} />
            </div>
          );
        }

        return null;
      })()}

      {logs && logs.length > 0 && (
        <div className="mx-2 mb-2 mt-1 overflow-hidden rounded-lg">
          <ToolLogsView
            logs={logs}
            working={loadingStatus === 'loading'}
            isStartExpanded={
              loadingStatus === 'loading' || responseStyle === 'detailed' || responseStyle === null
            }
          />
        </div>
      )}

      {liveOutput && (
        <div className="mx-2 mb-2 mt-1 overflow-hidden rounded-lg">
          <LiveOutputView output={liveOutput} />
        </div>
      )}

      {toolResults.length === 0 &&
        progressEntries.length > 0 &&
        progressEntries.map((entry, index) => (
          <div className="mx-2 mb-2 mt-1 rounded-lg p-3" key={index}>
            <ProgressBar progress={entry.progress} total={entry.total} message={entry.message} />
          </div>
        ))}

      {/* Tool output + details in one tabbed card */}
      {!isCancelledMessage && (isToolDetails || toolResults.length > 0) && (
        <ToolContentTabs
          toolCall={toolCall}
          results={toolResults}
          hasDetails={Boolean(isToolDetails)}
        />
      )}

      {(() => {
        if (loadingStatus === 'loading') return null;
        const subagentSessionId = getSubagentSessionId(toolResponse, notifications);
        if (!subagentSessionId) return null;
        return (
          <div className="mx-2 mb-2 mt-1 overflow-hidden rounded-lg">
            <button
              onClick={() => {
                window.electron.createChatWindow({
                  resumeSessionId: subagentSessionId,
                  viewType: 'pair',
                });
              }}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary hover:bg-background-tertiary transition-colors cursor-pointer"
            >
              <ExternalLink className="w-3 h-3 flex-shrink-0" />
              <span>{intl.formatMessage(i18n.viewSubagentSession)}</span>
            </button>
          </div>
        );
      })()}
    </ToolCallExpandable>
  );
}

function ToolDetailsContent({
  toolCall,
}: {
  toolCall: {
    name: string;
    arguments: Record<string, unknown>;
  };
}) {
  if (!toolCall.arguments) return null;
  return (
    <ToolCallArguments args={toolCall.arguments as Record<string, ToolCallArgumentValue>} />
  );
}

interface CodeModeViewProps {
  toolGraph?: ToolGraphNode[];
  code?: string;
}

function CodeModeView({ toolGraph, code }: CodeModeViewProps) {
  const intl = useIntl();
  const renderGraph = () => {
    const graph = toolGraph ?? [];
    if (graph.length === 0) return null;

    const lines: string[] = [];

    graph.forEach((node, index) => {
      const dependsOn = Array.isArray(node?.depends_on) ? node.depends_on : [];
      const deps =
        dependsOn.length > 0 ? ` (uses ${dependsOn.map((d) => d + 1).join(', ')})` : '';
      lines.push(`${index + 1}. ${node?.tool ?? ''}: ${node?.description ?? ''}${deps}`);
    });

    return lines.join('\n');
  };

  return (
    <div className="px-4 py-2">
      {toolGraph && (
        <pre className="font-mono text-xs text-text-tertiary whitespace-pre-wrap">{renderGraph()}</pre>
      )}
      {code && (
        <div className="-mx-4 mt-2">
          <ToolCallExpandable
            label={<span className="pl-4 font-sans text-sm">{intl.formatMessage(i18n.code)}</span>}
            isStartExpanded={false}
          >
            <MarkdownContent
              content={'```javascript\n' + code + '\n```'}
              className="whitespace-pre-wrap max-w-full overflow-x-auto"
            />
          </ToolCallExpandable>
        </div>
      )}
    </div>
  );
}

function LiveOutputView({ output }: { output: string }) {
  const outputRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [output]);

  // 不再套「输出」折叠标签：卡片标题已经说明在跑什么命令，
  // 流式内容直接呈现，与最终结果的排版保持一致。
  return (
    <div ref={outputRef} className="max-h-[20rem] overflow-y-auto px-3 py-2">
      <CommandOutput text={output} />
    </div>
  );
}

function looksLikeMarkdown(text: string): boolean {
  const sample = text.slice(0, 4000);
  if (/^@@ .*@@/m.test(sample)) return false;
  const signals = [
    /^#{1,6}\s+\S/m,
    /^\s*[-*]\s+\S/m,
    /^\s*\d+[.)]\s+\S/m,
    /```/,
    /`[^`\n]+`/,
    /\*\*[^*\n]+\*\*/,
  ].filter((pattern) => pattern.test(sample)).length;
  return signals >= 2;
}

function ToolResultContent({
  toolCall,
  result,
}: {
  toolCall: {
    name: string;
    arguments: Record<string, unknown>;
  };
  result: ContentBlock;
}) {
  const intl = useIntl();
  const isShell = toolCall.name.toLowerCase().includes('shell');
  const isGrep = toolCall.name.toLowerCase().includes('grep');
  const hasText = (c: ContentBlock): c is ContentBlock & { text: string } =>
    'text' in c && typeof (c as Record<string, unknown>).text === 'string';

  const hasImage = (c: ContentBlock): c is ContentBlock & { data: string; mimeType: string } => {
    if (!('data' in c && 'mimeType' in c)) return false;
    const mimeType = (c as Record<string, unknown>).mimeType;
    return typeof mimeType === 'string' && mimeType.startsWith('image');
  };

  const hasResource = (c: ContentBlock): c is ContentBlock & { resource: unknown } =>
    'resource' in c;

  return (
    <div className="text-text-primary">
      {hasText(result) &&
        (looksLikeMarkdown(result.text) ? (
          <MarkdownContent content={result.text} />
        ) : isShell ? (
          <CommandOutput text={result.text} />
        ) : isGrep ? (
          <GrepOutput text={result.text} />
        ) : (
          <pre className="max-w-full overflow-x-auto whitespace-pre-wrap font-mono text-xs text-text-primary">
            {result.text.trim()}
          </pre>
        ))}
      {hasImage(result) && (
        <img
          src={`data:${result.mimeType};base64,${result.data}`}
          alt={intl.formatMessage(i18n.toolResultAlt)}
          className="my-2 h-auto max-w-full rounded-md"
          onError={(e) => {
            console.error('Failed to load image');
            e.currentTarget.style.display = 'none';
          }}
        />
      )}
      {hasResource(result) && (
        <pre className="font-sans text-sm text-text-primary">
          {JSON.stringify(result, null, 2)}
        </pre>
      )}
    </div>
  );
}

function ToolContentTabs({
  toolCall,
  results,
  hasDetails,
}: {
  toolCall: {
    name: string;
    arguments: Record<string, unknown>;
  };
  results: ContentBlock[];
  hasDetails: boolean;
}) {
  const intl = useIntl();
  // 层级：输出是结果，占主体；参数是输入，降级为卡片底部的次要折叠。
  // 两者不再是平级 Tab——之前那样会让「结果」和「入参」看起来同等重要。
  const [detailsOpen, setDetailsOpen] = useState(false);

  // 命令成功但没输出时，不必留一整块空白灰区。
  const hasVisibleOutput = results.some((result) => {
    if ('text' in result && typeof (result as { text?: unknown }).text === 'string') {
      return (result as { text: string }).text.trim().length > 0;
    }
    return true; // 图片/资源类结果一定有内容
  });

  return (
    <div className="mx-2 mb-2 mt-1 overflow-hidden rounded-lg">
      {hasVisibleOutput && (
        <div className="px-3 pb-2 pt-1">
          {results.map((result, index) => (
            <ToolResultContent key={index} toolCall={toolCall} result={result} />
          ))}
        </div>
      )}

      {!hasVisibleOutput && results.length > 0 && (
        <div className="px-3 py-1.5 text-[11px] text-text-tertiary">
          {intl.formatMessage(i18n.noOutput)}
        </div>
      )}

      {hasDetails && (
        <div className="mt-1 border-t border-border-primary/60">
          <button
            type="button"
            onClick={() => setDetailsOpen((value) => !value)}
            aria-expanded={detailsOpen}
            className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-[11px] text-text-tertiary/80 transition-colors hover:text-text-secondary"
          >
            <ChevronRight
              className={cn(
                'size-3 shrink-0 opacity-70 transition-transform',
                detailsOpen && 'rotate-90'
              )}
            />
            {intl.formatMessage(i18n.toolDetails)}
          </button>
          {detailsOpen && (
            <div className="px-3 pb-2 text-text-primary">
              <ToolDetailsContent toolCall={toolCall} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SubagentLogEntry({ log }: { log: string }) {
  const subagentMatch = log.match(/^\[subagent:(\w+)\]\s*([\s\S]*)/);
  if (!subagentMatch) {
    return <span className="font-sans text-sm text-text-tertiary">{log}</span>;
  }

  const [, , rest] = subagentMatch;
  const [firstLine, ...detailLines] = rest.split('\n');
  const parts = firstLine.split(' | ');
  const toolName = parts[0]?.trim() || firstLine;
  const extensionName = parts[1]?.trim();

  return (
    <div className="font-sans text-sm text-text-tertiary">
      <span className="flex items-center gap-1.5">
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-background-info flex-shrink-0" />
        <span className="font-medium text-text-secondary">{toolName}</span>
        {extensionName && <span className="text-text-tertiary opacity-60">· {extensionName}</span>}
      </span>
      {detailLines.length > 0 && (
        <pre className="ml-3 mt-0.5 text-xs text-text-tertiary whitespace-pre-wrap">
          {detailLines.join('\n')}
        </pre>
      )}
    </div>
  );
}

function ToolLogsView({
  logs,
  working,
  isStartExpanded,
}: {
  logs: string[];
  working: boolean;
  isStartExpanded: boolean;
}) {
  const intl = useIntl();
  const boxRef = useRef<HTMLDivElement>(null);

  // Whenever logs update, jump to the newest entry
  useEffect(() => {
    if (boxRef.current) {
      boxRef.current.scrollTop = boxRef.current.scrollHeight;
    }
  }, [logs.length]);
  // normally we do not want to put .length on an array in react deps:
  //
  // if the objects inside the array change but length doesn't change you want updates
  //
  // in this case, this is array of strings which once added do not change so this cuts
  // down on the possibility of unwanted runs

  const subagentLogCount = logs.filter((l) => l.startsWith('[subagent:')).length;
  const labelText =
    subagentLogCount > 0
      ? intl.formatMessage(i18n.activityCount, { count: subagentLogCount })
      : intl.formatMessage(i18n.logs);

  return (
    <ToolCallExpandable
      label={
        <span className="pl-4 py-1 font-sans text-sm flex items-center">
          <span>{labelText}</span>
          {working && (
            <div className="mx-2 inline-block">
              <span
                className="inline-block animate-spin rounded-full border-2 border-t-transparent border-current"
                style={{ width: 8, height: 8 }}
                role="status"
                aria-label={intl.formatMessage(i18n.loadingSpinner)}
              />
            </div>
          )}
        </span>
      }
      isStartExpanded={isStartExpanded}
    >
      <div
        ref={boxRef}
        className={`flex flex-col items-start space-y-2 overflow-y-auto p-4 ${working ? 'max-h-[4rem]' : 'max-h-[20rem]'}`}
      >
        {logs.map((log, i) => (
          <SubagentLogEntry key={i} log={log} />
        ))}
      </div>
    </ToolCallExpandable>
  );
}

const ProgressBar = ({ progress, total, message }: Omit<Progress, 'progressToken'>) => {
  const isDeterminate = typeof total === 'number';
  const percent = isDeterminate ? Math.min((progress / total!) * 100, 100) : 0;

  return (
    <div className="w-full space-y-2">
      {message && <div className="font-sans text-sm text-text-tertiary">{message}</div>}

      <div className="w-full bg-background-secondary rounded-full h-4 overflow-hidden relative">
        {isDeterminate ? (
          <div
            className="bg-background-info h-full transition-all duration-300"
            style={{ width: `${percent}%` }}
          />
        ) : (
          <div className="absolute inset-0 animate-indeterminate bg-background-info" />
        )}
      </div>
    </div>
  );
};
