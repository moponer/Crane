import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  ArrowUpCircle,
  AudioLines,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  MoreHorizontal,
  Trash2,
  Copy,
  ExternalLink,
  Edit2,
  Plus,
  Pin,
  PinOff,
  Search,
  X,
} from 'lucide-react';
import { motion } from 'framer-motion';
import { useNavigationContext } from './NavigationContext';
import { useNavigationSessions } from '../../hooks/useNavigationSessions';
import {
  NAV_ITEMS,
  WORKFLOW_PATHS,
  MORE_PATHS,
  getNavItemLabel,
  type NavItem,
} from '../../hooks/useNavigationItems';
import { AppEvents } from '../../constants/events';
import { InlineEditText } from '../common/InlineEditText';
import { SessionIndicators } from '../SessionIndicators';
import AccountMenu from './AccountMenu';
import {
  acpRenameSession,
  acpDeleteSession,
  acpForkSession,
  acpListSessions,
  type SessionListItem,
} from '../../acp/sessions';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/Tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { toast } from 'react-toastify';
import { errorMessage } from '../../utils/conversionUtils';
import { formatMessageTimestamp, formatRelativeTimestamp } from '../../utils/timeUtils';
import { cn } from '../../utils';
import type { ProjectGroup } from '../../utils/projectSessions';
import { defineMessages, useIntl } from '../../i18n';

type StreamState = 'idle' | 'loading' | 'streaming' | 'error';

interface SessionStatus {
  streamState: StreamState;
  hasUnreadActivity: boolean;
}

const i18n = defineMessages({
  chats: {
    id: 'navigationPanel.chats',
    defaultMessage: 'Chats',
  },
  noChats: {
    id: 'navigationPanel.noChats',
    defaultMessage: 'No recent chats',
  },
  loadingChats: {
    id: 'navigationPanel.loadingChats',
    defaultMessage: 'Loading chats…',
  },
  untitledSession: {
    id: 'navigationPanel.untitledSession',
    defaultMessage: 'Untitled session',
  },
  metaModel: {
    id: 'navigationPanel.metaModel',
    defaultMessage: 'Model',
  },
  metaDirectory: {
    id: 'navigationPanel.metaDirectory',
    defaultMessage: 'Directory',
  },
  metaStatus: {
    id: 'navigationPanel.metaStatus',
    defaultMessage: 'Status',
  },
  metaCreated: {
    id: 'navigationPanel.metaCreated',
    defaultMessage: 'Created',
  },
  metaUpdated: {
    id: 'navigationPanel.metaUpdated',
    defaultMessage: 'Updated',
  },
  statusStreaming: {
    id: 'navigationPanel.statusStreaming',
    defaultMessage: 'Streaming',
  },
  statusError: {
    id: 'navigationPanel.statusError',
    defaultMessage: 'Error',
  },
  statusUnread: {
    id: 'navigationPanel.statusUnread',
    defaultMessage: 'Unread activity',
  },
  statusIdle: {
    id: 'navigationPanel.statusIdle',
    defaultMessage: 'Idle',
  },
  returnToActiveLiveVoice: {
    id: 'liveVoice.returnToActive',
    defaultMessage: 'Return to active Live voice',
  },
  collapseSidebar: {
    id: 'navigationPanel.collapseSidebar',
    defaultMessage: 'Collapse sidebar',
  },
  expandSidebar: {
    id: 'navigationPanel.expandSidebar',
    defaultMessage: 'Expand sidebar',
  },
  updateAvailable: {
    id: 'navigationPanel.updateAvailable',
    defaultMessage: 'Update {version}',
  },
  updateBadge: {
    id: 'navigationPanel.updateBadge',
    defaultMessage: 'Update',
  },
  installUpdate: {
    id: 'navigationPanel.installUpdate',
    defaultMessage: 'Install update',
  },
  updating: {
    id: 'navigationPanel.updating',
    defaultMessage: 'Updating...',
  },
  updateProgress: {
    id: 'navigationPanel.updateProgress',
    defaultMessage: 'Updating {percent}%',
  },
  upToDate: {
    id: 'navigationPanel.upToDate',
    defaultMessage: "You're up to date",
  },
  updateFailed: {
    id: 'navigationPanel.updateFailed',
    defaultMessage: 'Update failed: {error}',
  },
  newChat: {
    id: 'navigationPanel.newChat',
    defaultMessage: 'New chat',
  },
  moreActions: {
    id: 'navigationPanel.moreActions',
    defaultMessage: 'More actions',
  },
  renameSession: {
    id: 'sessions.action.editName',
    defaultMessage: 'Edit session name',
  },
  duplicateSession: {
    id: 'sessions.action.duplicate',
    defaultMessage: 'Duplicate session',
  },
  openInNewWindow: {
    id: 'sessions.action.openNewWindow',
    defaultMessage: 'Open in new window',
  },
  deleteSession: {
    id: 'sessions.action.delete',
    defaultMessage: 'Delete session',
  },
  deleteConfirm: {
    id: 'sessions.delete.message',
    defaultMessage:
      'Are you sure you want to delete the session "{name}"? This action cannot be undone.',
  },
  deleteFailed: {
    id: 'sessions.toast.deleteFailed',
    defaultMessage: 'Failed to delete session "{name}": {error}',
  },
  duplicateFailed: {
    id: 'sessions.toast.duplicateFailed',
    defaultMessage: 'Failed to duplicate session: {error}',
  },
  searchPlaceholder: {
    id: 'sessions.searchPlaceholder',
    defaultMessage: 'Search history...',
  },
  noResults: {
    id: 'sessions.search.noResults',
    defaultMessage: 'No matching sessions found',
  },
  loadMore: {
    id: 'navigationPanel.loadMore',
    defaultMessage: 'Load more',
  },
  loadingMore: {
    id: 'sessions.loadingMore',
    defaultMessage: 'Loading more sessions...',
  },
  pinSession: {
    id: 'navigationPanel.pinSession',
    defaultMessage: 'Pin',
  },
  unpinSession: {
    id: 'navigationPanel.unpinSession',
    defaultMessage: 'Unpin',
  },
  projectActions: {
    id: 'navigationPanel.projectActions',
    defaultMessage: 'Project actions',
  },
  openProjectFolder: {
    id: 'navigationPanel.openProjectFolder',
    defaultMessage: 'Open in file manager',
  },
  copyProjectPath: {
    id: 'navigationPanel.copyProjectPath',
    defaultMessage: 'Copy path',
  },
  pathCopied: {
    id: 'navigationPanel.pathCopied',
    defaultMessage: 'Path copied to clipboard',
  },
});

/** 会话置顶（钉住）本地持久化：acp 暂无 pin 字段，先按客户端记住 */
const NAV_PIN_KEY = 'crane.nav.pinnedSessions';

const navItemClass = (active: boolean) =>
  cn(
    'flex flex-row items-center gap-3 outline-none no-drag w-full',
    'rounded-full px-3 py-2 text-sm font-medium transition-colors',
    active
      ? 'bg-background-tertiary text-text-primary'
      : 'text-text-primary hover:bg-background-tertiary/60'
  );

interface NavRowProps {
  item: NavItem;
  active: boolean;
  onClick: () => void;
}

const NavRow: React.FC<NavRowProps> = ({ item, active, onClick }) => {
  const intl = useIntl();
  const Icon = item.icon;
  return (
    <button onClick={onClick} className={navItemClass(active)}>
      <Icon className="w-5 h-5 flex-shrink-0 text-text-secondary" />
      <span className="text-left flex-1 truncate">{getNavItemLabel(item, intl)}</span>
    </button>
  );
};

interface RailButtonProps {
  item: NavItem;
  active: boolean;
  onClick: () => void;
}

/** 折叠态只显示图标：图标 + tooltip，作为侧栏收起后的常驻导航。 */
const RailButton: React.FC<RailButtonProps> = ({ item, active, onClick }) => {
  const intl = useIntl();
  const Icon = item.icon;
  const label = getNavItemLabel(item, intl);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          title={label}
          className={cn(
            'no-drag grid h-10 w-10 place-items-center rounded-lg transition-colors',
            active
              ? 'bg-background-tertiary text-text-primary'
              : 'text-text-secondary hover:bg-background-tertiary/70 hover:text-text-primary'
          )}
        >
          <Icon className="h-5 w-5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
};

export const NavigationRail: React.FC = () => {
  const intl = useIntl();
  const location = useLocation();
  const navigate = useNavigate();
  const { setIsNavExpanded } = useNavigationContext();

  const isWorkflowActive = WORKFLOW_PATHS.includes(location.pathname);
  const isMoreActive = MORE_PATHS.includes(location.pathname);

  return (
    <div className="flex h-full flex-col items-center gap-1 pb-3 pt-2">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => setIsNavExpanded(true)}
            aria-label={intl.formatMessage(i18n.expandSidebar)}
            title={intl.formatMessage(i18n.expandSidebar)}
            className="no-drag grid h-10 w-10 place-items-center rounded-lg text-text-secondary transition-colors hover:bg-background-tertiary/70 hover:text-text-primary"
          >
            <PanelLeftOpen className="h-5 w-5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">{intl.formatMessage(i18n.expandSidebar)}</TooltipContent>
      </Tooltip>
      <div className="mt-1 flex flex-col items-center gap-1">
        <RailButton
          item={NAV_ITEMS[0]}
          active={location.pathname === '/'}
          onClick={() => navigate('/')}
        />
        <RailButton
          item={NAV_ITEMS[1]}
          active={isWorkflowActive}
          onClick={() => navigate(NAV_ITEMS[1].path)}
        />
        <RailButton
          item={NAV_ITEMS[2]}
          active={isMoreActive}
          onClick={() => navigate(NAV_ITEMS[2].path)}
        />
      </div>
      <div className="mt-auto">
        <AccountMenu collapsed />
      </div>
    </div>
  );
};

interface SessionRowProps {
  session: SessionListItem;
  active: boolean;
  isLiveVoiceActive: boolean;
  status: SessionStatus | undefined;
  pinned: boolean;
  onClick: () => void;
  onRenamed: () => void;
  onTogglePin: () => void;
}

const formatTimestamp = (value?: string): string | null => {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return formatMessageTimestamp(parsed / 1000);
};

const MetaRow: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="flex gap-2">
    <span className="text-text-inverse/60 flex-shrink-0">{label}</span>
    <span className="text-right ml-auto break-all">{value}</span>
  </div>
);

interface SessionTooltipContentProps {
  session: SessionListItem;
  statusLabel: string;
}

const SessionTooltipContent: React.FC<SessionTooltipContentProps> = ({ session, statusLabel }) => {
  const intl = useIntl();
  const model = session.modelId
    ? session.providerId
      ? `${session.modelId} (${session.providerId})`
      : session.modelId
    : session.providerId;
  const created = formatTimestamp(session.createdAt);
  const updated = formatTimestamp(session.lastMessageAt ?? session.updatedAt);

  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="font-medium break-words">
        {session.name || intl.formatMessage(i18n.untitledSession)}
      </div>
      <div className="flex flex-col gap-0.5">
        {model && <MetaRow label={intl.formatMessage(i18n.metaModel)} value={model} />}
        {session.workingDir && (
          <MetaRow label={intl.formatMessage(i18n.metaDirectory)} value={session.workingDir} />
        )}
        <MetaRow label={intl.formatMessage(i18n.metaStatus)} value={statusLabel} />
        {created && <MetaRow label={intl.formatMessage(i18n.metaCreated)} value={created} />}
        {updated && <MetaRow label={intl.formatMessage(i18n.metaUpdated)} value={updated} />}
      </div>
    </div>
  );
};

const SessionRow: React.FC<SessionRowProps> = ({
  session,
  active,
  isLiveVoiceActive,
  status,
  pinned,
  onClick,
  onRenamed,
  onTogglePin,
}) => {
  const intl = useIntl();
  const [isEditing, setIsEditing] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  // 菜单「重命名」触发行内编辑：递增这个值即可
  const [editSignal, setEditSignal] = useState(0);
  const isStreaming = status?.streamState === 'streaming';
  const hasError = status?.streamState === 'error';
  const hasUnread = status?.hasUnreadActivity ?? false;
  const updated = formatRelativeTimestamp(session.lastMessageAt ?? session.updatedAt);

  const statusLabel = isStreaming
    ? intl.formatMessage(i18n.statusStreaming)
    : hasError
      ? intl.formatMessage(i18n.statusError)
      : hasUnread
        ? intl.formatMessage(i18n.statusUnread)
        : intl.formatMessage(i18n.statusIdle);

  const stop = (e: React.MouseEvent) => e.stopPropagation();

  const handleOpenInNewWindow = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation();
      window.electron?.createChatWindow?.({
        dir: session.workingDir,
        resumeSessionId: session.id,
        viewType: 'pair',
      });
    },
    [session.id, session.workingDir]
  );

  const handleDuplicate = useCallback(async () => {
    try {
      await acpForkSession(session.id);
      window.dispatchEvent(new CustomEvent(AppEvents.SESSION_CREATED));
      onRenamed();
    } catch (error) {
      toast.error(
        intl.formatMessage(i18n.duplicateFailed, {
          error: errorMessage(error, 'Unknown error'),
        })
      );
    }
  }, [session.id, onRenamed, intl]);

  const handleDelete = useCallback(async () => {
    const name = session.name || intl.formatMessage(i18n.untitledSession);
    if (!window.confirm(intl.formatMessage(i18n.deleteConfirm, { name }))) return;
    try {
      await acpDeleteSession(session.id);
      window.dispatchEvent(
        new CustomEvent(AppEvents.SESSION_DELETED, { detail: { sessionId: session.id } })
      );
      onRenamed();
    } catch (error) {
      toast.error(
        intl.formatMessage(i18n.deleteFailed, {
          name,
          error: errorMessage(error, 'Unknown error'),
        })
      );
    }
  }, [session.id, session.name, onRenamed, intl]);

  return (
    <Tooltip open={tooltipOpen && !isEditing} onOpenChange={setTooltipOpen} delayDuration={400}>
      <TooltipTrigger asChild>
        <div
          role="button"
          tabIndex={isEditing ? -1 : 0}
          aria-current={active ? 'page' : undefined}
          onClick={() => !isEditing && onClick()}
          onKeyDown={(e) => {
            if (isEditing) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onClick();
            }
          }}
          className={cn(
            'group relative flex items-center gap-1.5 rounded-full px-2 py-1.5 text-sm transition-colors',
            'cursor-pointer hover:bg-background-tertiary/60',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-info/70',
            active && 'bg-background-tertiary'
          )}
        >
          {/* 与分组标题的文件夹图标同宽的状态槽：标题始终对齐分组内容 */}
          <span className="grid size-3.5 flex-shrink-0 place-items-center">
            <SessionIndicators isStreaming={isStreaming} hasUnread={hasUnread} hasError={hasError} />
          </span>
          <InlineEditText
            value={session.name}
            onSave={async (newName) => {
              await acpRenameSession(session.id, newName);
              window.dispatchEvent(
                new CustomEvent(AppEvents.SESSION_RENAMED, {
                  detail: { sessionId: session.id, newName, userInitiated: true },
                })
              );
              onRenamed();
            }}
            placeholder={intl.formatMessage(i18n.untitledSession)}
            disabled={isStreaming}
            singleClickEdit={false}
            editSignal={editSignal}
            className="truncate text-text-primary flex-1 !px-0 !py-0 hover:bg-transparent"
            editClassName="!text-sm"
            onEditStart={() => setIsEditing(true)}
            onEditEnd={() => setIsEditing(false)}
          />
          {pinned && <Pin className="h-3 w-3 flex-shrink-0 text-text-info" aria-hidden />}
          {isLiveVoiceActive && (
            <AudioLines
              className="w-3.5 h-3.5 flex-shrink-0 text-text-info"
              aria-label={intl.formatMessage(i18n.returnToActiveLiveVoice)}
            />
          )}
          {!isEditing && updated && (
            <span className="ml-auto shrink-0 text-xs tabular-nums text-text-tertiary">
              {updated}
            </span>
          )}
          {/* hover / 键盘聚焦时浮出的行内操作（对齐参考：⋯ 菜单 + 删除） */}
          <div
            onClick={stop}
            className={cn(
              'absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded-full pl-1 pr-1',
              'bg-background-tertiary/95 backdrop-blur-sm',
              'pointer-events-none opacity-0 transition-opacity',
              'group-hover:pointer-events-auto group-hover:opacity-100',
              'group-focus-within:pointer-events-auto group-focus-within:opacity-100'
            )}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onTogglePin();
              }}
              aria-label={intl.formatMessage(pinned ? i18n.unpinSession : i18n.pinSession)}
              title={intl.formatMessage(pinned ? i18n.unpinSession : i18n.pinSession)}
              className="grid size-6 place-items-center rounded-full text-text-tertiary transition-colors hover:bg-background-primary/60 hover:text-text-primary"
            >
              {pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  onClick={stop}
                  aria-label={intl.formatMessage(i18n.moreActions)}
                  title={intl.formatMessage(i18n.moreActions)}
                  className="grid size-6 place-items-center rounded-full text-text-tertiary transition-colors hover:bg-background-primary/60 hover:text-text-primary"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48" onClick={stop}>
                <DropdownMenuItem onSelect={onTogglePin}>
                  {pinned ? (
                    <PinOff className="mr-2 h-3.5 w-3.5" />
                  ) : (
                    <Pin className="mr-2 h-3.5 w-3.5" />
                  )}
                  {intl.formatMessage(pinned ? i18n.unpinSession : i18n.pinSession)}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setEditSignal((s) => s + 1)}>
                  <Edit2 className="mr-2 h-3.5 w-3.5" />
                  {intl.formatMessage(i18n.renameSession)}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => handleOpenInNewWindow()}>
                  <ExternalLink className="mr-2 h-3.5 w-3.5" />
                  {intl.formatMessage(i18n.openInNewWindow)}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={handleDuplicate}>
                  <Copy className="mr-2 h-3.5 w-3.5" />
                  {intl.formatMessage(i18n.duplicateSession)}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={handleDelete}
                  className="text-text-danger focus:text-text-danger"
                >
                  <Trash2 className="mr-2 h-3.5 w-3.5" />
                  {intl.formatMessage(i18n.deleteSession)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void handleDelete();
              }}
              aria-label={intl.formatMessage(i18n.deleteSession)}
              title={intl.formatMessage(i18n.deleteSession)}
              className="grid size-6 place-items-center rounded-full text-text-tertiary transition-colors hover:bg-background-danger/15 hover:text-text-danger"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>
      </TooltipTrigger>
      <TooltipContent side="right" align="start" className="max-w-xs text-left">
        <SessionTooltipContent session={session} statusLabel={statusLabel} />
      </TooltipContent>
    </Tooltip>
  );
};

interface ProjectGroupRowProps {
  group: ProjectGroup;
  collapsed: boolean;
  onToggle: () => void;
}

/** 项目分组标题：悬停/聚焦时在同一行浮出项目操作菜单（对齐参考） */
const ProjectGroupRow: React.FC<ProjectGroupRowProps> = ({ group, collapsed, onToggle }) => {
  const intl = useIntl();
  const navigate = useNavigate();

  const handleNewChat = useCallback(() => {
    navigate('/', { state: { workingDir: group.path } });
  }, [group.path, navigate]);

  const handleOpenFolder = useCallback(() => {
    void window.electron?.openDirectoryInExplorer?.(group.path);
  }, [group.path]);

  const handleCopyPath = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(group.path);
      toast.success(intl.formatMessage(i18n.pathCopied));
    } catch (error) {
      toast.error(errorMessage(error, 'Unknown error'));
    }
  }, [group.path, intl]);

  return (
    <div
      role="button"
      tabIndex={0}
      aria-expanded={!collapsed}
      onClick={onToggle}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onToggle();
        }
      }}
      title={group.path}
      className="group relative mt-2 flex w-full cursor-pointer select-none items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-medium text-text-secondary transition-colors hover:bg-background-tertiary/50 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-info/60"
    >
      {/* 同一个图标槽：静止显示文件夹，悬停/聚焦切换成展开或收起 */}
      <span className="relative grid size-3.5 flex-shrink-0 place-items-center text-text-tertiary">
        {collapsed ? (
          <ChevronRight className="size-3.5" aria-hidden />
        ) : (
          <>
            <Folder
              className="size-3.5 transition-opacity duration-150 group-hover:opacity-0 group-focus-within:opacity-0"
              aria-hidden
            />
            <ChevronDown
              className="absolute size-3.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
              aria-hidden
            />
          </>
        )}
      </span>
      <span className="min-w-0 flex-1 truncate">{group.label}</span>
      <div
        onClick={(event) => event.stopPropagation()}
        className={cn(
          'absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded-full pl-1 pr-1',
          'bg-background-tertiary/95 backdrop-blur-sm',
          'pointer-events-none opacity-0 transition-opacity',
          'group-hover:pointer-events-auto group-hover:opacity-100',
          'group-focus-within:pointer-events-auto group-focus-within:opacity-100'
        )}
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={intl.formatMessage(i18n.projectActions)}
              title={intl.formatMessage(i18n.projectActions)}
              className="grid size-6 place-items-center rounded-full text-text-tertiary transition-colors hover:bg-background-primary/60 hover:text-text-primary"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onSelect={handleNewChat}>
              <Plus className="mr-2 h-3.5 w-3.5" />
              {intl.formatMessage(i18n.newChat)}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={handleOpenFolder}>
              <FolderOpen className="mr-2 h-3.5 w-3.5" />
              {intl.formatMessage(i18n.openProjectFolder)}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void handleCopyPath()}>
              <Copy className="mr-2 h-3.5 w-3.5" />
              {intl.formatMessage(i18n.copyProjectPath)}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
};

export const Navigation: React.FC<{
  activeLiveVoiceSessionId: string | null;
}> = ({ activeLiveVoiceSessionId }) => {
  const intl = useIntl();
  const { isNavExpanded, setIsNavExpanded } = useNavigationContext();
  const location = useLocation();

  const isActive = useCallback((path: string) => location.pathname === path, [location.pathname]);

  const {
    recentSessions,
    recentSessionsByProject,
    isLoadingSessions,
    activeSessionId,
    fetchSessions,
    handleNavClick,
    handleSessionClick,
  } = useNavigationSessions();

  const [sessionStatuses, setSessionStatuses] = useState<Map<string, SessionStatus>>(new Map());
  const [updateState, setUpdateState] = useState<{
    available: boolean;
    version?: string;
    ready: boolean;
    busy: boolean;
    percent?: number;
  }>({ available: false, ready: false, busy: false });

  useEffect(() => {
    let cancelled = false;
    window.electron
      .getUpdateState()
      .then((state) => {
        if (cancelled || !state) return;
        setUpdateState((prev) => ({
          ...prev,
          available: state.updateAvailable,
          version: state.latestVersion ?? prev.version,
        }));
      })
      .catch(() => undefined);

    const unsubscribe = window.electron.onUpdaterEvent((event) => {
      if (event.event === 'update-available') {
        const version = (event.data as { version?: string } | undefined)?.version;
        // Keep `busy` untouched: the check that produced this event may itself
        // have been triggered by the badge, with a download about to follow.
        setUpdateState((prev) => ({
          ...prev,
          available: true,
          version: version ?? prev.version,
        }));
      } else if (event.event === 'download-progress') {
        const percent = (event.data as { percent?: number } | undefined)?.percent;
        setUpdateState((prev) => ({
          ...prev,
          busy: true,
          percent: typeof percent === 'number' ? Math.round(percent) : prev.percent,
        }));
      } else if (event.event === 'update-not-available') {
        setUpdateState((prev) => ({
          ...prev,
          available: false,
          ready: false,
          busy: false,
          percent: undefined,
        }));
      } else if (event.event === 'update-downloaded') {
        setUpdateState((prev) => ({
          ...prev,
          available: true,
          ready: true,
          busy: false,
          percent: undefined,
        }));
      } else if (event.event === 'error') {
        setUpdateState((prev) => ({ ...prev, busy: false, percent: undefined }));
      }
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  const handleUpdateClick = useCallback(async () => {
    if (updateState.busy) return;
    if (updateState.ready) {
      const result = await window.electron.installUpdate();
      if (result.error) {
        toast.error(intl.formatMessage(i18n.updateFailed, { error: result.error }));
      }
      return;
    }
    setUpdateState((prev) => ({ ...prev, busy: true }));
    try {
      const check = await window.electron.checkForUpdates();
      if (check.error) throw new Error(check.error);
      const download = await window.electron.downloadUpdate();
      if (download.error) {
        throw new Error(download.error);
      }
    } catch (error) {
      setUpdateState((prev) => ({ ...prev, busy: false }));
      toast.error(intl.formatMessage(i18n.updateFailed, { error: errorMessage(error) }));
    }
  }, [intl, updateState.busy, updateState.ready]);

  useEffect(() => {
    const handleStatusUpdate = (event: Event) => {
      const { sessionId, streamState } = (event as CustomEvent).detail;
      setSessionStatuses((prev) => {
        const existing = prev.get(sessionId);
        const shouldMarkUnread = existing?.streamState === 'streaming' && streamState === 'idle';
        const next = new Map(prev);
        next.set(sessionId, {
          streamState,
          hasUnreadActivity: existing?.hasUnreadActivity || shouldMarkUnread,
        });
        return next;
      });
    };

    window.addEventListener(AppEvents.SESSION_STATUS_UPDATE, handleStatusUpdate);
    return () => window.removeEventListener(AppEvents.SESSION_STATUS_UPDATE, handleStatusUpdate);
  }, []);

  const clearUnread = useCallback((sessionId: string) => {
    setSessionStatuses((prev) => {
      const status = prev.get(sessionId);
      if (status?.hasUnreadActivity) {
        const next = new Map(prev);
        next.set(sessionId, { ...status, hasUnreadActivity: false });
        return next;
      }
      return prev;
    });
  }, []);

  const navFocusRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isNavExpanded) {
      fetchSessions();
      requestAnimationFrame(() => navFocusRef.current?.focus());
    }
  }, [isNavExpanded, fetchSessions]);

  const [isChatsExpanded, setIsChatsExpanded] = useState(true);
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(new Set());

  // 默认只展开最顶部（最近活跃）的项目分组，其余收起；只在分组列表首次
  // 加载时初始化一次，之后用户的展开/收起操作不被会话刷新覆盖。
  const projectCollapseInitializedRef = useRef(false);
  useEffect(() => {
    if (projectCollapseInitializedRef.current || recentSessionsByProject.length === 0) return;
    projectCollapseInitializedRef.current = true;
    setCollapsedProjects(new Set(recentSessionsByProject.slice(1).map((group) => group.path)));
  }, [recentSessionsByProject]);

  const toggleProjectCollapsed = useCallback((path: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  // 置顶（钉住）会话：acp 暂无 pin 字段，先本地持久化（localStorage）
  const [pinnedSessions, setPinnedSessions] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(NAV_PIN_KEY);
      const arr = raw ? (JSON.parse(raw) as unknown) : [];
      return new Set(
        Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []
      );
    } catch {
      return new Set();
    }
  });
  const togglePin = useCallback((id: string) => {
    setPinnedSessions((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(NAV_PIN_KEY, JSON.stringify([...next]));
      } catch {
        /* 本地存储写不进去就只影响记忆，不影响界面 */
      }
      return next;
    });
  }, []);
  const sortPinned = useCallback(
    (arr: SessionListItem[]) =>
      [...arr].sort((a, b) => Number(pinnedSessions.has(b.id)) - Number(pinnedSessions.has(a.id))),
    [pinnedSessions]
  );

  // 搜索（全量历史）：走 acpListSessions(keyword) 后端检索。
  // 首次最多翻 10 页 / 200 条；还有下一页时出「加载更多」（每次再翻 5 页 / 100 条）。
  const [searchOpen, setSearchOpen] = useState(false);
  const [navSearch, setNavSearch] = useState('');
  const [searchResults, setSearchResults] = useState<SessionListItem[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchCursor, setSearchCursor] = useState<string | null>(null);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchNonce, setSearchNonce] = useState(0);
  const searchSeq = useRef(0);
  const q = navSearch.trim();
  useEffect(() => {
    if (!q) {
      searchSeq.current += 1;
      setSearchResults([]);
      setSearchLoading(false);
      setSearchLoadingMore(false);
      setSearchError(null);
      setSearchCursor(null);
      setSearchHasMore(false);
      return;
    }
    const seq = ++searchSeq.current;
    setSearchLoading(true);
    setSearchLoadingMore(false);
    setSearchError(null);
    setSearchCursor(null);
    setSearchHasMore(false);
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const acc: SessionListItem[] = [];
          const seen = new Set<string>();
          let cursor: string | null = null;
          let pages = 0;
          do {
            const resp = await acpListSessions(cursor, { keyword: q, includeAcp: true });
            if (seq !== searchSeq.current) return;
            for (const s of resp.sessions) {
              if (!seen.has(s.id)) {
                seen.add(s.id);
                acc.push(s);
              }
            }
            cursor = resp.nextCursor;
            pages += 1;
          } while (cursor && pages < 10 && acc.length < 200);
          if (seq !== searchSeq.current) return;
          setSearchResults(acc);
          setSearchCursor(cursor);
          setSearchHasMore(Boolean(cursor));
        } catch (e) {
          if (seq === searchSeq.current) {
            setSearchResults([]);
            setSearchError(e instanceof Error ? e.message : String(e));
          }
        } finally {
          if (seq === searchSeq.current) setSearchLoading(false);
        }
      })();
    }, 300);
    return () => clearTimeout(timer);
  }, [q, searchNonce]);

  const loadMoreSearch = useCallback(async () => {
    if (!q || searchLoadingMore || !searchCursor) return;
    const seq = searchSeq.current;
    setSearchLoadingMore(true);
    try {
      const seen = new Set(searchResults.map((s) => s.id));
      const acc: SessionListItem[] = [];
      let cursor: string | null = searchCursor;
      let pages = 0;
      do {
        const resp = await acpListSessions(cursor, { keyword: q, includeAcp: true });
        if (seq !== searchSeq.current) return;
        for (const s of resp.sessions) {
          if (!seen.has(s.id)) {
            seen.add(s.id);
            acc.push(s);
          }
        }
        cursor = resp.nextCursor;
        pages += 1;
      } while (cursor && pages < 5 && acc.length < 100);
      if (seq !== searchSeq.current) return;
      setSearchResults((prev) => [...prev, ...acc]);
      setSearchCursor(cursor);
      setSearchHasMore(Boolean(cursor));
    } catch (e) {
      if (seq === searchSeq.current) toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === searchSeq.current) setSearchLoadingMore(false);
    }
  }, [q, searchLoadingMore, searchCursor, searchResults]);

  const renderRow = useCallback(
    (session: SessionListItem) => (
      <SessionRow
        key={session.id}
        session={session}
        active={session.id === activeSessionId}
        isLiveVoiceActive={session.id === activeLiveVoiceSessionId}
        status={sessionStatuses.get(session.id)}
        pinned={pinnedSessions.has(session.id)}
        onClick={() => {
          clearUnread(session.id);
          handleSessionClick(session.id);
        }}
        onRenamed={() => {
          fetchSessions();
          // 搜索态下重跑一次检索，删除/改名后结果立即刷新
          setSearchNonce((n) => n + 1);
        }}
        onTogglePin={() => togglePin(session.id)}
      />
    ),
    [
      activeSessionId,
      activeLiveVoiceSessionId,
      sessionStatuses,
      pinnedSessions,
      clearUnread,
      handleSessionClick,
      fetchSessions,
      togglePin,
    ]
  );

  if (!isNavExpanded) return null;

  const appVersion = window.electron?.getVersion?.()?.replace(/^v/, '') ?? '';

  return (
    <motion.div
      ref={navFocusRef}
      tabIndex={-1}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      className="bg-background-secondary outline-none flex flex-col h-full"
    >
      <div className="flex h-[44px] flex-shrink-0 items-center justify-between px-4">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-[11px] font-medium text-text-tertiary">
            {appVersion ? `v${appVersion}` : ''}
          </span>
          {updateState.available && (
            <button
              type="button"
              onClick={() => void handleUpdateClick()}
              disabled={updateState.busy}
              title={
                updateState.ready
                  ? intl.formatMessage(i18n.installUpdate)
                  : updateState.version
                    ? intl.formatMessage(i18n.updateAvailable, { version: updateState.version })
                    : intl.formatMessage(i18n.updateBadge)
              }
              aria-label={intl.formatMessage(i18n.updateBadge)}
              className="inline-flex max-w-[150px] items-center gap-1 rounded-full bg-background-info px-1.5 py-0.5 text-[10px] font-medium text-text-inverse transition-colors hover:bg-background-info/90 disabled:opacity-70"
            >
              {updateState.busy ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <ArrowUpCircle className="size-3" />
              )}
              <span className="truncate">
                {updateState.busy
                  ? typeof updateState.percent === 'number'
                    ? intl.formatMessage(i18n.updateProgress, {
                        percent: updateState.percent,
                      })
                    : intl.formatMessage(i18n.updating)
                  : updateState.ready
                    ? intl.formatMessage(i18n.installUpdate)
                    : updateState.version
                      ? intl.formatMessage(i18n.updateAvailable, {
                          version: updateState.version,
                        })
                      : intl.formatMessage(i18n.updateBadge)}
              </span>
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setIsNavExpanded(false)}
          title={intl.formatMessage(i18n.collapseSidebar)}
          aria-label={intl.formatMessage(i18n.collapseSidebar)}
          className="grid size-7 place-items-center rounded-md text-text-tertiary transition-colors hover:bg-background-tertiary hover:text-text-primary"
        >
          <PanelLeftClose className="size-4" />
        </button>
      </div>

      <div className="px-2 flex flex-col gap-0.5">
        <NavRow
          item={NAV_ITEMS[0]}
          active={isActive('/')}
          onClick={() => handleNavClick('/')}
        />
        <NavRow
          item={NAV_ITEMS[1]}
          active={WORKFLOW_PATHS.some(isActive)}
          onClick={() => handleNavClick(NAV_ITEMS[1].path)}
        />
        <NavRow
          item={NAV_ITEMS[2]}
          active={MORE_PATHS.some(isActive)}
          onClick={() => handleNavClick(NAV_ITEMS[2].path)}
        />
      </div>

      <div className="flex-1 min-h-0 flex flex-col mt-3">
        <div className="mt-1 flex items-center justify-between pr-2">
          <button
            onClick={() => setIsChatsExpanded((v) => !v)}
            aria-expanded={isChatsExpanded}
            className="flex items-center gap-1.5 rounded-md px-4 py-1.5 text-xs font-semibold text-text-secondary transition-colors hover:bg-background-tertiary/50 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-info/60"
          >
            {isChatsExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <span>{intl.formatMessage(i18n.chats)}</span>
          </button>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() =>
                setSearchOpen((v) => {
                  if (v) setNavSearch('');
                  return !v;
                })
              }
              aria-label={intl.formatMessage(i18n.searchPlaceholder)}
              aria-pressed={searchOpen}
              title={intl.formatMessage(i18n.searchPlaceholder)}
              className={cn(
                'grid size-7 place-items-center rounded-md text-text-tertiary transition-colors hover:bg-background-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-info/60',
                searchOpen && 'bg-background-tertiary text-text-primary'
              )}
            >
              <Search className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => handleNavClick('/')}
              aria-label={intl.formatMessage(i18n.newChat)}
              title={intl.formatMessage(i18n.newChat)}
              className="grid size-7 place-items-center rounded-md text-text-tertiary transition-colors hover:bg-background-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-info/60"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>
        {isChatsExpanded && searchOpen && (
          <div className="px-2 pb-1">
            <div className="flex items-center gap-1.5 rounded-md bg-background-tertiary/60 px-2 py-1">
              <Search className="h-3.5 w-3.5 flex-shrink-0 text-text-tertiary" />
              <input
                autoFocus
                value={navSearch}
                onChange={(e) => setNavSearch(e.target.value)}
                placeholder={intl.formatMessage(i18n.searchPlaceholder)}
                className="min-w-0 flex-1 bg-transparent text-xs text-text-primary outline-none placeholder:text-text-tertiary"
              />
              {navSearch && (
                <button
                  type="button"
                  onClick={() => setNavSearch('')}
                  aria-label="Clear"
                  title="Clear"
                  className="grid size-5 flex-shrink-0 place-items-center rounded text-text-tertiary transition-colors hover:text-text-primary"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        )}
        {isChatsExpanded && (
          <div className="nav-chats-scroll flex-1 min-h-0 overflow-y-auto px-2 pb-2 mt-1">
            {q ? (
              searchLoading ? (
                <div className="px-3 py-2 text-xs text-text-secondary" role="status">
                  {intl.formatMessage(i18n.loadingChats)}
                </div>
              ) : searchError ? (
                <div className="px-3 py-2 text-xs text-text-danger" role="alert">
                  {searchError}
                </div>
              ) : searchResults.length === 0 ? (
                <div className="px-3 py-2 text-xs text-text-secondary">
                  {intl.formatMessage(i18n.noResults)}
                </div>
              ) : (
                <>
                  {sortPinned(searchResults).map(renderRow)}
                  {searchHasMore && (
                    <button
                      type="button"
                      onClick={() => void loadMoreSearch()}
                      disabled={searchLoadingMore}
                      className="mx-1 mt-2 flex w-[calc(100%_-_0.5rem)] items-center justify-center rounded-md px-2 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:bg-background-tertiary/50 hover:text-text-primary disabled:cursor-default disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-info/60"
                    >
                      {searchLoadingMore
                        ? intl.formatMessage(i18n.loadingMore)
                        : intl.formatMessage(i18n.loadMore)}
                    </button>
                  )}
                </>
              )
            ) : recentSessions.length === 0 ? (
              <div className="px-3 py-2 text-xs text-text-secondary">
                {intl.formatMessage(isLoadingSessions ? i18n.loadingChats : i18n.noChats)}
              </div>
            ) : recentSessionsByProject.length > 1 ? (
              recentSessionsByProject.map((group: ProjectGroup) => {
                const isCollapsed = collapsedProjects.has(group.path);
                return (
                  <React.Fragment key={group.path}>
                    <ProjectGroupRow
                      group={group}
                      collapsed={isCollapsed}
                      onToggle={() => toggleProjectCollapsed(group.path)}
                    />
                    {!isCollapsed && <>{sortPinned(group.sessions).map(renderRow)}</>}
                  </React.Fragment>
                );
              })
            ) : (
              <>{sortPinned(recentSessions).map(renderRow)}</>
            )}
          </div>
        )}
      </div>

      <div className="px-2 pt-2 pb-2 border-t border-border-secondary">
        <AccountMenu />
      </div>
    </motion.div>
  );
};
