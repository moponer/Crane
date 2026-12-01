import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit2,
  FileJson,
  LoaderCircle,
  MoreHorizontal,
  PanelLeft,
  Puzzle,
  Server,
  Sparkles,
} from 'lucide-react';
import { toast } from 'react-toastify';
import { AppEvents } from '../constants/events';
import { defineMessages, useIntl } from '../i18n';
import { getDiagnosticsReport } from '../acp/diagnostics';
import { acpExportSession, acpForkSession, acpRenameSession } from '../acp/sessions';
import { getSessionDisplayName } from '../sessions';
import { getConfiguredExtensions, setConfigExtensionEnabled, type ConfiguredExtensionEntry } from '../acp/extensions';
import { listSkillSources } from '../acp/sources';
import SessionModeMenu from './sessions/SessionModeMenu';
import { useNavigationContextSafe } from './Layout/NavigationContext';
import type { Session } from '../types/session';
import type { TokenState } from '../types/chat';
import type { Message } from '../types/message';
import { errorMessage } from '../utils/conversionUtils';
import { cn } from '../utils';
import { Button } from './ui/button';
import { Switch } from './ui/switch';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import CreateEditRecipeModal from './recipes/CreateEditRecipeModal';
import { acpChatSessionStore } from '../acp/chatSessionStore';
import type { Recipe } from '../recipe';
import { buildRecipeDraftFromSession } from '../utils/sessionRecipe';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

const i18n = defineMessages({
  actionsLabel: {
    id: 'sessionActionsHeader.actionsLabel',
    defaultMessage: 'Session actions',
  },
  cacheHit: {
    id: 'sessionActionsHeader.cacheHit',
    defaultMessage: 'Cache hit',
  },
  cacheHitRate: {
    id: 'sessionActionsHeader.cacheHitRate',
    defaultMessage: 'Cache hit rate',
  },
  renameSession: {
    id: 'sessionActionsHeader.renameSession',
    defaultMessage: 'Rename session',
  },
  duplicateSession: {
    id: 'sessionActionsHeader.duplicateSession',
    defaultMessage: 'Duplicate session',
  },
  viewJson: {
    id: 'sessionActionsHeader.viewJson',
    defaultMessage: 'View session JSON',
  },
  saveAsRecipe: {
    id: 'sessionActionsHeader.saveAsRecipe',
    defaultMessage: 'Save session as recipe',
  },
  recipeDraftDescription: {
    id: 'sessionActionsHeader.recipeDraftDescription',
    defaultMessage: 'Draft generated from session “{title}”. Review and edit before saving.',
  },
  recipeDraftIntro: {
    id: 'sessionActionsHeader.recipeDraftIntro',
    defaultMessage: 'Generated from a Crane session. Review and edit these steps before running.',
  },
  recipeDraftUser: {
    id: 'sessionActionsHeader.recipeDraftUser',
    defaultMessage: 'User',
  },
  recipeDraftAssistant: {
    id: 'sessionActionsHeader.recipeDraftAssistant',
    defaultMessage: 'Assistant',
  },
  recipeDraftEmpty: {
    id: 'sessionActionsHeader.recipeDraftEmpty',
    defaultMessage: 'There is no session content to turn into a recipe yet.',
  },
  viewModelInteractions: {
    id: 'sessionActionsHeader.viewModelInteractions',
    defaultMessage: 'View recent model interactions',
  },
  renameTitle: {
    id: 'sessionActionsHeader.renameTitle',
    defaultMessage: 'Rename Session',
  },
  renamePlaceholder: {
    id: 'sessionActionsHeader.renamePlaceholder',
    defaultMessage: 'Enter session name',
  },
  cancel: {
    id: 'sessionActionsHeader.cancel',
    defaultMessage: 'Cancel',
  },
  save: {
    id: 'sessionActionsHeader.save',
    defaultMessage: 'Save',
  },
  saving: {
    id: 'sessionActionsHeader.saving',
    defaultMessage: 'Saving...',
  },
  renamed: {
    id: 'sessionActionsHeader.renamed',
    defaultMessage: 'Session renamed',
  },
  renameFailed: {
    id: 'sessionActionsHeader.renameFailed',
    defaultMessage: 'Failed to rename session: {error}',
  },
  duplicated: {
    id: 'sessionActionsHeader.duplicated',
    defaultMessage: 'Session duplicated',
  },
  duplicateFailed: {
    id: 'sessionActionsHeader.duplicateFailed',
    defaultMessage: 'Failed to duplicate session: {error}',
  },
  jsonTitle: {
    id: 'sessionActionsHeader.jsonTitle',
    defaultMessage: 'Session JSON',
  },
  modelInteractionsTitle: {
    id: 'sessionActionsHeader.modelInteractionsTitle',
    defaultMessage: 'Recent model interactions',
  },
  loadingJson: {
    id: 'sessionActionsHeader.loadingJson',
    defaultMessage: 'Loading JSON...',
  },
  jsonFailed: {
    id: 'sessionActionsHeader.jsonFailed',
    defaultMessage: 'Failed to load session JSON: {error}',
  },
  modelInteractionsFailed: {
    id: 'sessionActionsHeader.modelInteractionsFailed',
    defaultMessage: 'Failed to load model interactions: {error}',
  },
  close: {
    id: 'sessionActionsHeader.close',
    defaultMessage: 'Close',
  },
  copyJson: {
    id: 'sessionActionsHeader.copyJson',
    defaultMessage: 'Copy JSON',
  },
  copiedJson: {
    id: 'sessionActionsHeader.copiedJson',
    defaultMessage: 'Session JSON copied',
  },
  copiedModelInteractions: {
    id: 'sessionActionsHeader.copiedModelInteractions',
    defaultMessage: 'Recent model interactions copied',
  },
  fullTextTitle: {
    id: 'sessionActionsHeader.fullTextTitle',
    defaultMessage: 'Text value',
  },
  copyText: {
    id: 'sessionActionsHeader.copyText',
    defaultMessage: 'Copy text',
  },
  tokenUsageTitle: {
    id: 'sessionActionsHeader.tokenUsageTitle',
    defaultMessage: 'Token usage',
  },
  cacheRead: {
    id: 'sessionActionsHeader.cacheRead',
    defaultMessage: 'Cache read',
  },
  cacheWrite: {
    id: 'sessionActionsHeader.cacheWrite',
    defaultMessage: 'Cache write',
  },
  inputTokens: {
    id: 'sessionActionsHeader.inputTokens',
    defaultMessage: 'Input',
  },
  outputTokens: {
    id: 'sessionActionsHeader.outputTokens',
    defaultMessage: 'Output',
  },
  totalTokens: {
    id: 'sessionActionsHeader.totalTokens',
    defaultMessage: 'Total',
  },
  sessionCost: {
    id: 'sessionActionsHeader.sessionCost',
    defaultMessage: 'Cost',
  },
  contextLabel: {
    id: 'sessionActionsHeader.contextLabel',
    defaultMessage: 'Extensions & skills',
  },
  extensionsLabel: {
    id: 'sessionActionsHeader.extensionsLabel',
    defaultMessage: 'Extensions & MCP',
  },
  mcpLabel: {
    id: 'sessionActionsHeader.mcpLabel',
    defaultMessage: 'MCP',
  },
  pluginsLabel: {
    id: 'sessionActionsHeader.pluginsLabel',
    defaultMessage: 'Plugins',
  },
  noMcp: {
    id: 'sessionActionsHeader.noMcp',
    defaultMessage: 'No MCP servers enabled',
  },
  noPlugins: {
    id: 'sessionActionsHeader.noPlugins',
    defaultMessage: 'No plugins enabled',
  },
  skillsLabel: {
    id: 'sessionActionsHeader.skillsLabel',
    defaultMessage: 'Skills',
  },
  noExtensions: {
    id: 'sessionActionsHeader.noExtensions',
    defaultMessage: 'No extensions enabled in this session',
  },
  noSkills: {
    id: 'sessionActionsHeader.noSkills',
    defaultMessage: 'No skills available',
  },
  toolsCount: {
    id: 'sessionActionsHeader.toolsCount',
    defaultMessage: '{count, plural, one {# tool} other {# tools}}',
  },
  contextLoading: {
    id: 'sessionActionsHeader.contextLoading',
    defaultMessage: 'Loading…',
  },
  toggleSidebar: {
    id: 'sessionActionsHeader.toggleSidebar',
    defaultMessage: 'Toggle sidebar',
  },
  copiedText: {
    id: 'sessionActionsHeader.copiedText',
    defaultMessage: 'Text copied',
  },
});

const LONG_STRING_THRESHOLD = 180;
const STRING_PREVIEW_START = 96;
const STRING_PREVIEW_END = 56;

function ContextSubMenu({
  icon,
  label,
  count,
  emptyLabel,
  children,
}: {
  icon: ReactNode;
  label: string;
  count: number;
  emptyLabel: string;
  children: ReactNode;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="gap-2 text-xs">
        <span className="text-text-secondary">{icon}</span>
        <span className="flex-1 text-text-primary">{label}</span>
        <span className="font-mono text-[11px] text-text-tertiary">{count}</span>
        <ChevronRight className="size-3.5 text-text-tertiary" />
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-80 w-72 overflow-auto">
        {count === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-text-tertiary">{emptyLabel}</div>
        ) : (
          children
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function ContextToggleRow({
  icon,
  label,
  checked,
  onCheckedChange,
}: {
  icon: ReactNode;
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div
      className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-xs hover:bg-background-secondary"
      onClick={(event) => event.stopPropagation()}
    >
      <span className="shrink-0 text-text-secondary">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-text-primary" title={label}>
        {label}
      </span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} aria-label={label} />
    </div>
  );
}

interface SessionActionsHeaderProps {
  session?: Session;
  onSessionChange: (updater: (session: Session) => Session) => void;
  className?: string;
  tokenState?: TokenState;
  messages?: Message[];
}

interface ParsedSessionJson {
  value: unknown;
  pretty: string;
}

interface FullTextSelection {
  path: string;
  value: string;
}

interface SkillItem {
  name: string;
  description: string;
  path: string;
  enabled: boolean;
  global: boolean;
}

type JsonDialogKind = 'session' | 'modelInteractions';

function parseSessionJson(json: string): ParsedSessionJson {
  const value = JSON.parse(json) as unknown;
  return {
    value,
    pretty: JSON.stringify(value, null, 2),
  };
}

function parseJsonLine(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return line;
  }
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getNodePath(parentPath: string, key: string, isArrayItem: boolean): string {
  if (isArrayItem) {
    return `${parentPath}[${key}]`;
  }

  return /^[A-Za-z_$][\w$]*$/.test(key)
    ? `${parentPath}.${key}`
    : `${parentPath}[${JSON.stringify(key)}]`;
}

function getStringPreview(value: string): string {
  if (value.length <= LONG_STRING_THRESHOLD) {
    return JSON.stringify(value);
  }

  return JSON.stringify(
    `${value.slice(0, STRING_PREVIEW_START)} ... ${value.slice(-STRING_PREVIEW_END)}`
  );
}

function JsonPrimitiveValue({
  value,
  path,
  onOpenText,
}: {
  value: unknown;
  path: string;
  onOpenText: (selection: FullTextSelection) => void;
}) {
  if (typeof value === 'string') {
    const isLong = value.length > LONG_STRING_THRESHOLD;
    const preview = getStringPreview(value);

    if (isLong) {
      return (
        <button
          type="button"
          className="min-w-0 rounded-sm text-left text-blue-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring-info dark:text-blue-300 break-all"
          onClick={() => onOpenText({ path, value })}
          title={path}
        >
          {preview}
        </button>
      );
    }

    return (
      <span className="min-w-0 text-emerald-700 dark:text-emerald-300 break-all">{preview}</span>
    );
  }

  if (typeof value === 'number') {
    return <span className="text-purple-700 dark:text-purple-300">{value}</span>;
  }

  if (typeof value === 'boolean') {
    return <span className="text-amber-700 dark:text-amber-300">{String(value)}</span>;
  }

  if (value === null) {
    return <span className="text-text-secondary">null</span>;
  }

  return <span className="text-text-secondary">{String(value)}</span>;
}

function JsonTreeNode({
  label,
  value,
  depth,
  path,
  isArrayItem = false,
  onOpenText,
}: {
  label?: string;
  value: unknown;
  depth: number;
  path: string;
  isArrayItem?: boolean;
  onOpenText: (selection: FullTextSelection) => void;
}) {
  const isArray = Array.isArray(value);
  const isRecord = isJsonRecord(value);
  const isContainer = isArray || isRecord;
  const [isOpen, setIsOpen] = useState(depth < 3);

  const labelNode =
    label === undefined ? null : (
      <span className="text-text-secondary">{isArrayItem ? label : JSON.stringify(label)}:</span>
    );

  if (!isContainer) {
    return (
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-1 px-1 py-0.5">
        {labelNode}
        <JsonPrimitiveValue value={value} path={path} onOpenText={onOpenText} />
      </div>
    );
  }

  const entries = isArray
    ? value.map((item, index) => [String(index), item] as const)
    : Object.entries(value);
  const openToken = isArray ? '[' : '{';
  const closeToken = isArray ? ']' : '}';
  const countLabel = isArray
    ? `${entries.length} ${entries.length === 1 ? 'item' : 'items'}`
    : `${entries.length} ${entries.length === 1 ? 'key' : 'keys'}`;

  return (
    <div className="min-w-0">
      <button
        type="button"
        className="flex max-w-full items-baseline gap-1 rounded-sm px-1 py-0.5 text-left transition-colors hover:bg-background-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring-info"
        onClick={() => entries.length > 0 && setIsOpen((open) => !open)}
      >
        {entries.length > 0 ? (
          isOpen ? (
            <ChevronDown className="mt-0.5 size-3.5 shrink-0 text-text-secondary" />
          ) : (
            <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-text-secondary" />
          )
        ) : (
          <span className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 flex flex-wrap items-baseline gap-x-1">
          {labelNode}
          <span>{openToken}</span>
          {!isOpen && entries.length > 0 && (
            <span className="text-text-secondary">{countLabel}</span>
          )}
          {(!isOpen || entries.length === 0) && <span>{closeToken}</span>}
        </span>
      </button>

      {isOpen && entries.length > 0 && (
        <div className="ml-3 border-l border-border-primary/70 pl-3">
          {entries.map(([key, childValue]) => (
            <JsonTreeNode
              key={`${path}.${key}`}
              label={key}
              value={childValue}
              depth={depth + 1}
              path={getNodePath(path, key, isArray)}
              isArrayItem={isArray}
              onOpenText={onOpenText}
            />
          ))}
          <div className="px-1 py-0.5">{closeToken}</div>
        </div>
      )}
    </div>
  );
}

function JsonTree({
  value,
  onOpenText,
}: {
  value: unknown;
  onOpenText: (selection: FullTextSelection) => void;
}) {
  return (
    <div className="min-w-0 font-mono text-xs leading-5 text-text-primary">
      <JsonTreeNode value={value} depth={0} path="root" onOpenText={onOpenText} />
    </div>
  );
}

export default function SessionActionsHeader({
  session,
  onSessionChange,
  className,
  tokenState,
  messages,
}: SessionActionsHeaderProps) {
  const intl = useIntl();
  const navigation = useNavigationContextSafe();
  const [isRenameOpen, setIsRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);
  const [isJsonOpen, setIsJsonOpen] = useState(false);
  const [jsonDialogKind, setJsonDialogKind] = useState<JsonDialogKind>('session');
  const [jsonValue, setJsonValue] = useState<unknown>(null);
  const [jsonText, setJsonText] = useState('');
  const [isJsonLoading, setIsJsonLoading] = useState(false);
  const [isModelInteractionsLoading, setIsModelInteractionsLoading] = useState(false);
  const [isDuplicating, setIsDuplicating] = useState(false);
  const [recipeDraft, setRecipeDraft] = useState<Recipe | null>(null);
  const [fullTextSelection, setFullTextSelection] = useState<FullTextSelection | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextLoading, setContextLoading] = useState(false);
  const [configuredExtensions, setConfiguredExtensions] = useState<
    ConfiguredExtensionEntry[] | null
  >(null);
  const [skillItems, setSkillItems] = useState<SkillItem[] | null>(null);
  const jsonLoadRequestId = useRef(0);

  const title = useMemo(() => (session ? getSessionDisplayName(session) : ''), [session]);

  useEffect(() => {
    if (session && isRenameOpen) {
      setRenameValue(getSessionDisplayName(session));
    }
  }, [isRenameOpen, session]);

  const handleRename = useCallback(async () => {
    if (!session || isRenaming) return;

    const trimmedName = renameValue.trim();
    if (!trimmedName) return;

    if (trimmedName === session.name) {
      setIsRenameOpen(false);
      return;
    }

    setIsRenaming(true);
    try {
      await acpRenameSession(session.id, trimmedName);
      flushSync(() => setIsRenameOpen(false));
      document.body.style.removeProperty('pointer-events');
      onSessionChange((current) => ({ ...current, name: trimmedName, user_set_name: true }));
      window.dispatchEvent(
        new CustomEvent(AppEvents.SESSION_RENAMED, {
          detail: { sessionId: session.id, newName: trimmedName, userInitiated: true },
        })
      );
      toast.success(intl.formatMessage(i18n.renamed));
    } catch (error) {
      toast.error(
        intl.formatMessage(i18n.renameFailed, {
          error: errorMessage(error, 'Unknown error'),
        })
      );
    } finally {
      setIsRenaming(false);
    }
  }, [intl, isRenaming, onSessionChange, renameValue, session]);

  const handleDuplicate = useCallback(async () => {
    if (!session || isDuplicating) return;

    setIsDuplicating(true);
    try {
      await acpForkSession(session.id);
      window.dispatchEvent(new CustomEvent(AppEvents.SESSION_CREATED));
      toast.success(intl.formatMessage(i18n.duplicated));
    } catch (error) {
      toast.error(
        intl.formatMessage(i18n.duplicateFailed, {
          error: errorMessage(error, 'Unknown error'),
        })
      );
    } finally {
      setIsDuplicating(false);
    }
  }, [intl, isDuplicating, session]);

  const handleSaveAsRecipe = useCallback(() => {
    if (!session?.id) return;
    const snapshot = acpChatSessionStore.getSnapshot(session.id);
    const sessionTitle = getSessionDisplayName(session);
    const draft = buildRecipeDraftFromSession({
      sessionName: sessionTitle,
      messages: snapshot?.messages ?? [],
      labels: {
        description: intl.formatMessage(i18n.recipeDraftDescription, { title: sessionTitle }),
        intro: intl.formatMessage(i18n.recipeDraftIntro),
        user: intl.formatMessage(i18n.recipeDraftUser),
        assistant: intl.formatMessage(i18n.recipeDraftAssistant),
      },
    });
    if (!draft) {
      toast.error(intl.formatMessage(i18n.recipeDraftEmpty));
      return;
    }
    setRecipeDraft(draft);
  }, [session, intl]);

  const handleViewJson = useCallback(async () => {
    if (!session) return;

    const loadRequestId = ++jsonLoadRequestId.current;
    setIsJsonOpen(true);
    setJsonDialogKind('session');
    setJsonValue(null);
    setJsonText('');
    setIsModelInteractionsLoading(false);
    setIsJsonLoading(true);
    try {
      const json = await acpExportSession(session.id);
      const parsed = parseSessionJson(json);
      if (jsonLoadRequestId.current !== loadRequestId) return;
      setJsonValue(parsed.value);
      setJsonText(parsed.pretty);
    } catch (error) {
      if (jsonLoadRequestId.current !== loadRequestId) return;
      setIsJsonOpen(false);
      toast.error(
        intl.formatMessage(i18n.jsonFailed, {
          error: errorMessage(error, 'Unknown error'),
        })
      );
    } finally {
      if (jsonLoadRequestId.current === loadRequestId) {
        setIsJsonLoading(false);
      }
    }
  }, [intl, session]);

  const handleViewModelInteractions = useCallback(async () => {
    if (!session) return;

    const loadRequestId = ++jsonLoadRequestId.current;
    setIsJsonOpen(true);
    setJsonDialogKind('modelInteractions');
    setJsonValue(null);
    setJsonText('');
    setIsJsonLoading(false);
    setIsModelInteractionsLoading(true);
    try {
      const report = await getDiagnosticsReport(session.id, 'full');
      const interactions = report.logs.llm.map((log) => ({
        path: log.path,
        truncated: log.truncated,
        entries: log.content
          .split('\n')
          .filter((line) => line.trim().length > 0)
          .map(parseJsonLine),
      }));
      const text = JSON.stringify(interactions, null, 2);
      if (jsonLoadRequestId.current !== loadRequestId) return;
      setJsonValue(interactions);
      setJsonText(text);
    } catch (error) {
      if (jsonLoadRequestId.current !== loadRequestId) return;
      setIsJsonOpen(false);
      toast.error(
        intl.formatMessage(i18n.modelInteractionsFailed, {
          error: errorMessage(error, 'Unknown error'),
        })
      );
    } finally {
      if (jsonLoadRequestId.current === loadRequestId) {
        setIsModelInteractionsLoading(false);
      }
    }
  }, [intl, session]);

  const handleCopyJson = useCallback(async () => {
    if (!jsonText) return;
    await navigator.clipboard.writeText(jsonText);
    toast.success(
      intl.formatMessage(
        jsonDialogKind === 'modelInteractions' ? i18n.copiedModelInteractions : i18n.copiedJson
      )
    );
  }, [intl, jsonDialogKind, jsonText]);

  const handleCopyFullText = useCallback(async () => {
    if (!fullTextSelection) return;
    await navigator.clipboard.writeText(fullTextSelection.value);
    toast.success(intl.formatMessage(i18n.copiedText));
  }, [fullTextSelection, intl]);

  const handleJsonOpenChange = useCallback((open: boolean) => {
    setIsJsonOpen(open);
    if (!open) {
      jsonLoadRequestId.current += 1;
      setIsJsonLoading(false);
      setIsModelInteractionsLoading(false);
      setFullTextSelection(null);
    }
  }, []);

  const refreshContextData = useCallback(async () => {
    if (!session) return;
    const [extensionsResult, skillsResult, disabledSkillsResult] = await Promise.allSettled([
      getConfiguredExtensions(),
      listSkillSources(session.working_dir),
      window.electron.skills.listDisabled(),
    ]);
    setConfiguredExtensions(
      extensionsResult.status === 'fulfilled' ? extensionsResult.value.extensions : []
    );
    const enabledSkills = skillsResult.status === 'fulfilled' ? skillsResult.value : [];
    const disabledSkills =
      disabledSkillsResult.status === 'fulfilled' ? disabledSkillsResult.value : [];
    setSkillItems([
      ...enabledSkills.map((skill) => ({
        name: skill.name,
        description: skill.description ?? '',
        path: skill.path,
        enabled: true,
        global: Boolean(skill.global),
      })),
      ...disabledSkills.map((skill) => ({
        name: skill.name,
        description: skill.description,
        path: `${skill.dir}/SKILL.md.disabled`,
        enabled: false,
        global: skill.global,
      })),
    ]);
  }, [session]);

  const handleContextOpen = useCallback(
    async (open: boolean) => {
      setContextOpen(open);
      if (!open || !session || contextLoading) return;
      setContextLoading(true);
      await refreshContextData();
      setContextLoading(false);
    },
    [contextLoading, refreshContextData, session]
  );

  const handleToggleExtension = useCallback(
    async (entry: ConfiguredExtensionEntry, enabled: boolean) => {
      if (!entry.configKey) return;
      try {
        await setConfigExtensionEnabled(entry.configKey, enabled);
        await refreshContextData();
      } catch (error) {
        toast.error(errorMessage(error, 'Unknown error'));
      }
    },
    [refreshContextData]
  );

  const handleToggleSkill = useCallback(
    async (skill: SkillItem, enabled: boolean) => {
      try {
        const result = await window.electron.skills.setEnabled(
          skill.path,
          enabled,
          enabled
            ? undefined
            : {
                name: skill.name,
                description: skill.description,
                global: skill.global,
              }
        );
        if (!result.ok) {
          throw new Error(`Failed to update skill ${skill.name}`);
        }
        await refreshContextData();
      } catch (error) {
        toast.error(errorMessage(error, 'Unknown error'));
      }
    },
    [refreshContextData]
  );

  const handleRenameKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') {
        void handleRename();
      }
    },
    [handleRename]
  );

  const aggregatedUsage = useMemo(() => {
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let totalTokens = 0;
    let cost = 0;
    for (const message of messages ?? []) {
      const messageUsage = message.metadata?.usage;
      if (!messageUsage) continue;
      inputTokens += messageUsage.inputTokens ?? 0;
      outputTokens += messageUsage.outputTokens ?? 0;
      cacheReadTokens += messageUsage.cacheReadTokens ?? 0;
      cacheWriteTokens += messageUsage.cacheWriteTokens ?? 0;
      totalTokens += messageUsage.totalTokens ?? 0;
      cost += messageUsage.cost ?? 0;
    }
    return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens, cost };
  }, [messages]);

  if (!session) {
    return null;
  }

  const isDialogOpen = isRenameOpen || isJsonOpen || fullTextSelection !== null;

  const projectName = (() => {
    const dir = (session.working_dir ?? '').replace(/[\\/]+$/, '');
    return dir.split(/[\\/]/).pop() || '';
  })();
  const projectInitial = projectName.charAt(0).toUpperCase() || 'C';
  const usage = session.accumulated_usage ?? session.usage;
  const cachedTokens = Math.max(
    aggregatedUsage.cacheReadTokens,
    usage?.cache_read_input_tokens ?? 0,
    tokenState?.accumulatedCacheReadTokens ?? 0
  );
  const inputTokens = Math.max(
    aggregatedUsage.inputTokens,
    usage?.input_tokens ?? 0,
    tokenState?.accumulatedInputTokens ?? 0
  );
  const outputTokens = Math.max(
    aggregatedUsage.outputTokens,
    usage?.output_tokens ?? 0,
    tokenState?.accumulatedOutputTokens ?? 0
  );
  const cacheWriteTokens = Math.max(
    aggregatedUsage.cacheWriteTokens,
    usage?.cache_write_input_tokens ?? 0,
    tokenState?.accumulatedCacheWriteTokens ?? 0
  );
  const totalTokens = Math.max(
    aggregatedUsage.totalTokens,
    usage?.total_tokens ?? 0,
    tokenState?.accumulatedTotalTokens ?? 0
  );
  const contextUsed = tokenState?.totalTokens ?? totalTokens;
  const contextLimit = tokenState?.contextLimit ?? session.model_config?.context_limit ?? null;
  const cacheBase = cachedTokens + inputTokens;
  const cacheRate = cacheBase > 0 ? Math.round((cachedTokens / cacheBase) * 100) : null;
  const ringPercent =
    contextLimit && contextLimit > 0
      ? Math.min(100, (contextUsed / contextLimit) * 100)
      : (cacheRate ?? 0);
  const formatCompact = (value: number) =>
    new Intl.NumberFormat(intl.locale, {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(value);
  const tokenLabel = formatCompact(contextUsed);
  const limitLabel = contextLimit ? formatCompact(contextLimit) : null;
  const cacheRateLabel = cacheRate === null ? '—' : `${cacheRate}%`;
  const sessionCost =
    session.accumulated_cost ?? tokenState?.accumulatedCost ?? aggregatedUsage.cost;
  const configured = configuredExtensions ?? [];
  const mcpExtensions = configured.filter(
    (ext) => ext.type === 'stdio' || ext.type === 'streamable_http'
  );
  const pluginExtensions = configured.filter(
    (ext) => ext.type === 'builtin' || ext.type === 'platform'
  );
  const skillList = skillItems ?? [];

  return (
    <>
      <div
        className={cn(
          'no-drag absolute left-4 right-4 top-[10px] flex items-center justify-between gap-3',
          isDialogOpen ? 'z-30' : 'z-50',
          className
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="grid size-5 shrink-0 place-items-center rounded-[5px] bg-background-tertiary text-[10px] font-semibold text-text-secondary">
            {projectInitial}
          </span>
          {projectName ? (
            <span className="hidden truncate text-xs text-text-tertiary sm:inline">
              {projectName} /
            </span>
          ) : null}
          <span
            className="max-w-[min(28rem,40vw)] truncate text-xs font-semibold text-text-primary"
            title={title}
          >
            {title}
          </span>
          <SessionModeMenu session={session} onSessionChange={onSessionChange} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="no-drag grid size-6 shrink-0 place-items-center rounded-md text-text-secondary transition-colors hover:bg-background-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring-info"
                aria-label={intl.formatMessage(i18n.actionsLabel)}
              >
                <MoreHorizontal className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuItem onSelect={() => setTimeout(() => setIsRenameOpen(true), 0)}>
                <Edit2 className="size-4" />
                {intl.formatMessage(i18n.renameSession)}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={isDuplicating} onSelect={() => void handleDuplicate()}>
                {isDuplicating ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <Copy className="size-4" />
                )}
                {intl.formatMessage(i18n.duplicateSession)}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={handleSaveAsRecipe}>
                <Sparkles className="size-4" />
                {intl.formatMessage(i18n.saveAsRecipe)}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleViewJson()}>
                {isJsonLoading ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <FileJson className="size-4" />
                )}
                {intl.formatMessage(i18n.viewJson)}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleViewModelInteractions()}>
                {isModelInteractionsLoading ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <Activity className="size-4" />
                )}
                {intl.formatMessage(i18n.viewModelInteractions)}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="no-drag flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors hover:bg-background-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring-info"
                title={`${intl.formatMessage(i18n.tokenUsageTitle)} · ${intl.formatMessage(
                  i18n.cacheHit
                )} ${cacheRateLabel}`}
              >
                <svg viewBox="0 0 20 20" className="size-4 -rotate-90" aria-hidden="true">
                  <circle
                    cx="10"
                    cy="10"
                    r="8"
                    fill="none"
                    stroke="var(--color-border-primary)"
                    strokeWidth="2.5"
                  />
                  <circle
                    cx="10"
                    cy="10"
                    r="8"
                    fill="none"
                    stroke="var(--color-text-info)"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeDasharray={`${(ringPercent / 100) * 50.27} 50.27`}
                  />
                </svg>
                <span className="text-xs font-medium text-text-primary">
                  {tokenLabel}
                  {limitLabel ? ` / ${limitLabel}` : ''}
                </span>
                <span className="hidden text-[11px] text-text-tertiary sm:inline">
                  {intl.formatMessage(i18n.cacheHit)} {cacheRateLabel}
                </span>
              </button>
            </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60 p-2">
                <DropdownMenuLabel>{intl.formatMessage(i18n.tokenUsageTitle)}</DropdownMenuLabel>
                {[
                  [intl.formatMessage(i18n.cacheHitRate), cacheRateLabel],
                  [intl.formatMessage(i18n.cacheHit), cachedTokens],
                  [intl.formatMessage(i18n.cacheWrite), cacheWriteTokens],
                  [intl.formatMessage(i18n.inputTokens), inputTokens],
                  [intl.formatMessage(i18n.outputTokens), outputTokens],
                  [intl.formatMessage(i18n.totalTokens), totalTokens],
                ].map(([label, value]) => (
                  <div key={label} className="flex items-center justify-between px-2 py-1 text-xs">
                    <span className="text-text-secondary">{label}</span>
                    <span className="font-mono text-text-primary">
                      {typeof value === 'number' ? value.toLocaleString() : value}
                    </span>
                  </div>
                ))}
                {sessionCost ? (
                  <div className="flex items-center justify-between border-t border-border-primary px-2 py-1 text-xs">
                    <span className="text-text-secondary">
                      {intl.formatMessage(i18n.sessionCost)}
                    </span>
                    <span className="font-mono text-text-primary">
                      {Number(sessionCost).toFixed(4)}
                    </span>
                  </div>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          <DropdownMenu open={contextOpen} onOpenChange={(open) => void handleContextOpen(open)}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="no-drag grid size-7 shrink-0 place-items-center rounded-md text-text-secondary transition-colors hover:bg-background-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring-info"
                title={intl.formatMessage(i18n.contextLabel)}
                aria-label={intl.formatMessage(i18n.contextLabel)}
              >
                <Puzzle className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64 p-2">
              {contextLoading ? (
                <div className="flex items-center gap-2 px-2 py-3 text-xs text-text-secondary">
                  <LoaderCircle className="size-3.5 animate-spin" />
                  {intl.formatMessage(i18n.contextLoading)}
                </div>
              ) : (
                <>
                  <DropdownMenuLabel>{intl.formatMessage(i18n.contextLabel)}</DropdownMenuLabel>
                  <ContextSubMenu
                    icon={<Server className="size-3.5" />}
                    label={intl.formatMessage(i18n.mcpLabel)}
                    count={mcpExtensions.length}
                    emptyLabel={intl.formatMessage(i18n.noMcp)}
                  >
                    {mcpExtensions.map((ext) => (
                      <ContextToggleRow
                        key={ext.configKey ?? ext.name}
                        icon={<Server className="size-3.5" />}
                        label={ext.name}
                        checked={ext.enabled}
                        onCheckedChange={(checked) => void handleToggleExtension(ext, checked)}
                      />
                    ))}
                  </ContextSubMenu>
                  <ContextSubMenu
                    icon={<Puzzle className="size-3.5" />}
                    label={intl.formatMessage(i18n.pluginsLabel)}
                    count={pluginExtensions.length}
                    emptyLabel={intl.formatMessage(i18n.noPlugins)}
                  >
                    {pluginExtensions.map((ext) => (
                      <ContextToggleRow
                        key={ext.configKey ?? ext.name}
                        icon={<Puzzle className="size-3.5" />}
                        label={ext.name}
                        checked={ext.enabled}
                        onCheckedChange={(checked) => void handleToggleExtension(ext, checked)}
                      />
                    ))}
                  </ContextSubMenu>
                  <ContextSubMenu
                    icon={<Sparkles className="size-3.5" />}
                    label={intl.formatMessage(i18n.skillsLabel)}
                    count={skillList.length}
                    emptyLabel={intl.formatMessage(i18n.noSkills)}
                  >
                    {skillList.map((skill) => (
                      <ContextToggleRow
                        key={skill.path}
                        icon={<Sparkles className="size-3.5" />}
                        label={skill.name}
                        checked={skill.enabled}
                        onCheckedChange={(checked) => void handleToggleSkill(skill, checked)}
                      />
                    ))}
                  </ContextSubMenu>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          {navigation ? (
            <button
              type="button"
              className="no-drag grid size-7 shrink-0 place-items-center rounded-md text-text-secondary transition-colors hover:bg-background-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring-info"
              title={intl.formatMessage(i18n.toggleSidebar)}
              aria-label={intl.formatMessage(i18n.toggleSidebar)}
              aria-pressed={navigation.isNavExpanded}
              onClick={() => navigation.setIsNavExpanded(!navigation.isNavExpanded)}
            >
              <PanelLeft className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      <Dialog open={isRenameOpen} onOpenChange={setIsRenameOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{intl.formatMessage(i18n.renameTitle)}</DialogTitle>
          </DialogHeader>
          <input
            type="text"
            value={renameValue}
            onChange={(event) => setRenameValue(event.target.value)}
            onKeyDown={handleRenameKeyDown}
            placeholder={intl.formatMessage(i18n.renamePlaceholder)}
            className="w-full rounded-lg border border-border-primary bg-background-primary p-3 text-text-primary outline-none focus:ring-2 focus:ring-ring-info"
            disabled={isRenaming}
            maxLength={200}
            autoFocus
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsRenameOpen(false)} disabled={isRenaming}>
              {intl.formatMessage(i18n.cancel)}
            </Button>
            <Button
              onClick={() => void handleRename()}
              disabled={isRenaming || !renameValue.trim()}
            >
              {isRenaming ? intl.formatMessage(i18n.saving) : intl.formatMessage(i18n.save)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isJsonOpen} onOpenChange={handleJsonOpenChange}>
        <DialogContent className="grid max-h-[85vh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              {intl.formatMessage(
                jsonDialogKind === 'modelInteractions'
                  ? i18n.modelInteractionsTitle
                  : i18n.jsonTitle
              )}
            </DialogTitle>
          </DialogHeader>
          <div className="min-h-0 overflow-hidden rounded-lg border border-border-primary bg-background-secondary">
            {isJsonLoading || isModelInteractionsLoading ? (
              <div className="flex h-64 items-center justify-center gap-2 text-sm text-text-secondary">
                <LoaderCircle className="size-4 animate-spin" />
                {intl.formatMessage(i18n.loadingJson)}
              </div>
            ) : (
              <div className="max-h-[60vh] overflow-auto p-3">
                <JsonTree value={jsonValue} onOpenText={setFullTextSelection} />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsJsonOpen(false)}>
              {intl.formatMessage(i18n.close)}
            </Button>
            <Button
              onClick={() => void handleCopyJson()}
              disabled={!jsonText || isJsonLoading || isModelInteractionsLoading}
            >
              {intl.formatMessage(i18n.copyJson)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!fullTextSelection}
        onOpenChange={(open) => !open && setFullTextSelection(null)}
      >
        <DialogContent className="grid max-h-[80vh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{intl.formatMessage(i18n.fullTextTitle)}</DialogTitle>
          </DialogHeader>
          {fullTextSelection && (
            <div className="min-h-0 space-y-3">
              <code className="block truncate rounded-md bg-background-secondary px-3 py-2 text-xs text-text-secondary">
                {fullTextSelection.path}
              </code>
              <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border-primary bg-background-secondary p-4 text-xs leading-5 text-text-primary">
                {fullTextSelection.value}
              </pre>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setFullTextSelection(null)}>
              {intl.formatMessage(i18n.close)}
            </Button>
            <Button onClick={() => void handleCopyFullText()} disabled={!fullTextSelection}>
              {intl.formatMessage(i18n.copyText)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {recipeDraft && (
        <CreateEditRecipeModal
          isOpen
          onClose={() => setRecipeDraft(null)}
          recipe={recipeDraft}
          isCreateMode
          recipeId={null}
        />
      )}
    </>
  );
}
