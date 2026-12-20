import { AppEvents } from '../../constants/events';
import React, { useEffect, useState, useRef, useCallback, useMemo, startTransition } from 'react';
import { defineMessages, useIntl } from '../../i18n';
import {
  MessageSquareText,
  AlertCircle,
  Calendar,
  Folder,
  Edit2,
  Trash2,
  Download,
  Upload,
  ExternalLink,
  Copy,
  ChevronDown,
  ChevronRight,
  Clock,
} from 'lucide-react';
import { Card } from '../ui/card';
import { Button } from '../ui/button';
import { Switch } from '../ui/switch';
import { ScrollArea } from '../ui/scroll-area';
import { formatMessageTimestamp } from '../../utils/timeUtils';
import { SearchView } from '../conversation/SearchView';
import { MainPanelLayout } from '../Layout/MainPanelLayout';
import { groupSessionsByDate, sessionActivityAt, type DateGroup } from '../../utils/dateUtils';
import { errorMessage } from '../../utils/conversionUtils';
import { Skeleton } from '../ui/skeleton';
import { toast } from 'react-toastify';
import { ConfirmationModal } from '../ui/ConfirmationModal';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import {
  acpDeleteSession,
  acpExportSession,
  acpForkSession,
  acpImportSession,
  acpListSessions,
  acpRenameSession,
  type SessionListItem,
} from '../../acp/sessions';
import type { SessionExportFormat } from '@aaif/goose-acp-client';
import { acpChatSessionActions } from '../../acp/chatSessionStore';
import { acpListAllBackgroundJobs } from '../../acp/backgroundJobs';
import { cancelAcpPermissionRequestsForSession } from '../../acp/permissionRequests';
import { cancelAcpElicitationRequestsForSession } from '../../acp/elicitationRequests';
import { getSearchShortcutText } from '../../utils/keyboardShortcuts';
import { cn } from '../../utils';

const i18n = defineMessages({
  editSessionTitle: { id: 'sessions.edit.title', defaultMessage: 'Edit Session Description' },
  editSessionPlaceholder: {
    id: 'sessions.edit.placeholder',
    defaultMessage: 'Enter session description',
  },
  cancel: { id: 'sessions.cancel', defaultMessage: 'Cancel' },
  save: { id: 'sessions.save', defaultMessage: 'Save' },
  saving: { id: 'sessions.saving', defaultMessage: 'Saving...' },
  sessionUpdated: {
    id: 'sessions.toast.updated',
    defaultMessage: 'Session description updated successfully',
  },
  sessionUpdateFailed: {
    id: 'sessions.toast.updateFailed',
    defaultMessage: 'Failed to update session description: {error}',
  },
  chatHistory: { id: 'sessions.chatHistory', defaultMessage: 'Chat history' },
  importSession: { id: 'sessions.import', defaultMessage: 'Import Session' },
  chatHistoryDesc: {
    id: 'sessions.chatHistoryDesc',
    defaultMessage: 'View and search your past conversations with Crane. {shortcut} to search.',
  },
  searchPlaceholder: { id: 'sessions.searchPlaceholder', defaultMessage: 'Search history...' },
  errorLoading: { id: 'sessions.error.loading', defaultMessage: 'Error Loading Sessions' },
  tryAgain: { id: 'sessions.error.tryAgain', defaultMessage: 'Try Again' },
  noSessions: { id: 'sessions.empty.title', defaultMessage: 'No chat sessions found' },
  noSessionsDesc: {
    id: 'sessions.empty.description',
    defaultMessage: 'Your chat history will appear here',
  },
  noMatching: { id: 'sessions.search.noResults', defaultMessage: 'No matching sessions found' },
  noMatchingDesc: {
    id: 'sessions.search.noResultsDesc',
    defaultMessage: 'Try adjusting your search terms',
  },
  loadingMore: { id: 'sessions.loadingMore', defaultMessage: 'Loading more sessions...' },
  deleteTitle: { id: 'sessions.delete.title', defaultMessage: 'Delete Session' },
  deleteMessage: {
    id: 'sessions.delete.message',
    defaultMessage:
      'Are you sure you want to delete the session "{name}"? This action cannot be undone.',
  },
  duplicateSuccess: {
    id: 'sessions.toast.duplicated',
    defaultMessage: 'Session "{name}" duplicated successfully',
  },
  duplicateFailed: {
    id: 'sessions.toast.duplicateFailed',
    defaultMessage: 'Failed to duplicate session: {error}',
  },
  deleteSuccess: { id: 'sessions.toast.deleted', defaultMessage: 'Session deleted successfully' },
  deleteFailed: {
    id: 'sessions.toast.deleteFailed',
    defaultMessage: 'Failed to delete session "{name}": {error}',
  },
  importSuccess: { id: 'sessions.toast.imported', defaultMessage: 'Session imported successfully' },
  importFailed: {
    id: 'sessions.toast.importFailed',
    defaultMessage: 'Failed to import session: {error}',
  },
  exportSuccess: { id: 'sessions.toast.exported', defaultMessage: 'Session exported successfully' },
  exportFailed: {
    id: 'sessions.toast.exportFailed',
    defaultMessage: 'Failed to export session: {error}',
  },
  copied: { id: 'sessions.toast.copied', defaultMessage: 'Copied to clipboard' },
  openInNewWindow: { id: 'sessions.action.openNewWindow', defaultMessage: 'Open in new window' },
  editSessionName: { id: 'sessions.action.editName', defaultMessage: 'Edit session name' },
  duplicateSession: { id: 'sessions.action.duplicate', defaultMessage: 'Duplicate session' },
  deleteSession: { id: 'sessions.action.delete', defaultMessage: 'Delete session' },
  exportSession: { id: 'sessions.action.export', defaultMessage: 'Export session' },
  exportAsJson: { id: 'sessions.action.exportJson', defaultMessage: 'JSON' },
  exportAsMarkdown: { id: 'sessions.action.exportMarkdown', defaultMessage: 'Markdown' },
  close: { id: 'sessions.close', defaultMessage: 'Close' },
  scheduledJobs: {
    id: 'sessions.scheduledJobs',
    defaultMessage: 'Scheduled Jobs',
  },
  scheduledJobsCount: {
    id: 'sessions.scheduledJobsCount',
    defaultMessage: '{count} {count, plural, one {job} other {jobs}}',
  },
  includeAcpSessions: {
    id: 'sessions.includeAcp',
    defaultMessage: 'Include ACP sessions',
  },
  acpBadge: { id: 'sessions.acpBadge', defaultMessage: 'ACP' },
  backgroundJobsBadge: {
    id: 'sessions.backgroundJobsBadge',
    defaultMessage: 'Background jobs: {count}',
  },
});

const INCLUDE_ACP_SESSIONS_KEY = 'sessions_include_acp';

interface EditSessionModalProps {
  session: SessionListItem | null;
  isOpen: boolean;
  onClose: () => void;
  onSave: (sessionId: string, newDescription: string) => Promise<void>;
}

const EditSessionModal = React.memo<EditSessionModalProps>(
  ({ session, isOpen, onClose, onSave }) => {
    const intl = useIntl();
    const [description, setDescription] = useState('');
    const [isUpdating, setIsUpdating] = useState(false);

    useEffect(() => {
      if (session && isOpen) {
        setDescription(session.name);
      } else if (!isOpen) {
        setDescription('');
        setIsUpdating(false);
      }
    }, [session, isOpen]);

    const handleSave = useCallback(async () => {
      if (!session) return;

      const trimmedDescription = description.trim();
      if (trimmedDescription === session.name) {
        onClose();
        return;
      }

      setIsUpdating(true);
      try {
        await acpRenameSession(session.id, trimmedDescription);
        await onSave(session.id, trimmedDescription);
        onClose();
        setTimeout(() => {
          toast.success(intl.formatMessage(i18n.sessionUpdated));
        }, 300);
      } catch (error) {
        const errMsg = errorMessage(error, 'Unknown error occurred');
        console.error('Failed to update session description:', errMsg);
        toast.error(intl.formatMessage(i18n.sessionUpdateFailed, { error: errMsg }));
        setDescription(session.name);
      } finally {
        setIsUpdating(false);
      }
    }, [session, description, onSave, onClose, intl]);

    const handleCancel = useCallback(() => {
      if (!isUpdating) {
        onClose();
      }
    }, [onClose, isUpdating]);

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter' && !isUpdating) {
          handleSave();
        } else if (e.key === 'Escape' && !isUpdating) {
          handleCancel();
        }
      },
      [handleSave, handleCancel, isUpdating]
    );

    const handleInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
      setDescription(e.target.value);
    }, []);

    if (!isOpen || !session) return null;

    return (
      <div className="fixed inset-0 z-[300] flex items-center justify-center bg-background-scrim">
        <div className="bg-background-primary border border-border-primary rounded-lg p-6 w-[500px] max-w-[90vw]">
          <h3 className="text-lg font-medium text-text-primary mb-4">
            {intl.formatMessage(i18n.editSessionTitle)}
          </h3>

          <div className="space-y-4">
            <div>
              <input
                id="session-description"
                type="text"
                value={description}
                onChange={handleInputChange}
                className="w-full p-3 border border-border-primary rounded-lg bg-background-primary text-text-primary focus:outline-none focus:ring-2 focus:ring-ring-info"
                placeholder={intl.formatMessage(i18n.editSessionPlaceholder)}
                autoFocus
                maxLength={200}
                onKeyDown={handleKeyDown}
                disabled={isUpdating}
              />
            </div>
          </div>

          <div className="flex justify-end space-x-3 mt-6">
            <Button onClick={handleCancel} variant="ghost" disabled={isUpdating}>
              {intl.formatMessage(i18n.cancel)}
            </Button>
            <Button
              onClick={handleSave}
              disabled={!description.trim() || isUpdating}
              variant="default"
            >
              {isUpdating ? intl.formatMessage(i18n.saving) : intl.formatMessage(i18n.save)}
            </Button>
          </div>
        </div>
      </div>
    );
  }
);

EditSessionModal.displayName = 'EditSessionModal';

// Debounce hook for search
function useDebounce<T>(value: T, delay: number): T {
  const [debouncedValue, setDebouncedValue] = useState<T>(value);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedValue(value);
    }, delay);

    return () => {
      window.clearTimeout(handler);
    };
  }, [value, delay]);

  return debouncedValue;
}

interface SessionListViewProps {
  onSelectSession: (sessionId: string) => void;
  /** 嵌在聚合页的 Tab 里：不再渲染外层布局与标题栏，由聚合页提供。 */
  embedded?: boolean;
}

interface SessionItemProps {
  session: SessionListItem;
  backgroundJobCount?: number;
  onSelectSession: (sessionId: string) => void;
  onEditClick: (session: SessionListItem) => void;
  onDuplicateClick: (session: SessionListItem) => void;
  onDeleteClick: (session: SessionListItem) => void;
  onExportClick: (session: SessionListItem, format: SessionExportFormat) => void;
  onOpenInNewWindow: (session: SessionListItem, e: React.MouseEvent) => void;
}

// 定义在模块作用域：放进组件体内会让每次渲染生成新组件类型，React.memo
// 失效，父组件一动所有会话卡片整体重挂。
const SessionItem = React.memo(function SessionItem({
  session,
  backgroundJobCount,
  onSelectSession,
  onEditClick,
  onDuplicateClick,
  onDeleteClick,
  onExportClick,
  onOpenInNewWindow,
}: SessionItemProps) {
  const intl = useIntl();

  const handleEditClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onEditClick(session);
    },
    [onEditClick, session]
  );

  const handleDuplicateClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onDuplicateClick(session);
    },
    [onDuplicateClick, session]
  );

  const handleDeleteClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onDeleteClick(session);
    },
    [onDeleteClick, session]
  );

  const handleCardClick = useCallback(() => {
    onSelectSession(session.id);
  }, [onSelectSession, session.id]);

  const handleExportSelect = useCallback(
    (format: SessionExportFormat) => {
      onExportClick(session, format);
    },
    [onExportClick, session]
  );

  const handleOpenInNewWindowClick = useCallback(
    (e: React.MouseEvent) => {
      onOpenInNewWindow(session, e);
    },
    [onOpenInNewWindow, session]
  );

  const displayName = session.name;

  return (
    <Card
      onClick={handleCardClick}
      className="group relative flex h-full cursor-pointer flex-col gap-0 rounded-lg px-3 py-2.5 transition-all duration-150 hover:border-border-secondary hover:shadow-default"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <h3
            className="min-w-0 flex-1 truncate text-sm font-medium leading-5"
            title={displayName}
          >
            {displayName}
          </h3>
          {session.sessionType === 'acp' && (
            <span className="shrink-0 rounded-full bg-background-secondary px-1.5 py-0.5 text-[10px] leading-3 text-text-tertiary">
              {intl.formatMessage(i18n.acpBadge)}
            </span>
          )}
          {backgroundJobCount ? (
            <span
              title={intl.formatMessage(i18n.backgroundJobsBadge, { count: backgroundJobCount })}
              className="shrink-0 rounded-full bg-background-info/15 px-1.5 py-0.5 text-[10px] leading-3 text-text-info"
            >
              {backgroundJobCount}
            </span>
          ) : null}
        </div>
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs leading-4 text-text-secondary">
          <span className="inline-flex shrink-0 items-center gap-1">
            <Calendar className="size-3 flex-shrink-0" />
            {formatMessageTimestamp(Date.parse(sessionActivityAt(session)) / 1000)}
          </span>
          <span className="inline-flex min-w-0 items-center gap-1">
            <Folder className="size-3 flex-shrink-0" />
            {/* 只显示最终目录名，完整路径放 tooltip。 */}
            <span className="truncate" title={session.workingDir}>
              {(session.workingDir ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ||
                session.workingDir}
            </span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1">
            <MessageSquareText className="size-3 flex-shrink-0" />
            <span className="font-mono">{session.messageCount}</span>
          </span>
        </div>
      </div>
      {/* 操作浮在右下角，不占布局高度（原先 opacity-0 仍占 ~32px）。 */}
      <div className="absolute bottom-1 right-1 flex gap-0.5 rounded-md bg-background-primary/95 px-0.5 opacity-0 shadow-sm transition-opacity group-hover:opacity-100 has-data-[state=open]:opacity-100">
        <button
          onClick={handleOpenInNewWindowClick}
          className="rounded p-1 hover:bg-background-secondary cursor-pointer"
          title={intl.formatMessage(i18n.openInNewWindow)}
        >
          <ExternalLink className="size-3 text-text-secondary hover:text-text-primary" />
        </button>
        <button
          onClick={handleEditClick}
          className="rounded p-1 hover:bg-background-secondary cursor-pointer"
          title={intl.formatMessage(i18n.editSessionName)}
        >
          <Edit2 className="size-3 text-text-secondary hover:text-text-primary" />
        </button>
        <button
          onClick={handleDuplicateClick}
          className="rounded p-1 hover:bg-background-secondary cursor-pointer"
          title={intl.formatMessage(i18n.duplicateSession)}
        >
          <Copy className="size-3 text-text-secondary hover:text-text-primary" />
        </button>
        <button
          onClick={handleDeleteClick}
          className="rounded p-1 hover:bg-background-danger/10 cursor-pointer transition-colors"
          title={intl.formatMessage(i18n.deleteSession)}
        >
          <Trash2 className="size-3 text-text-danger" />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              onClick={(e) => e.stopPropagation()}
              className="rounded p-1 hover:bg-background-secondary cursor-pointer"
              title={intl.formatMessage(i18n.exportSession)}
            >
              <Download className="size-3 text-text-secondary hover:text-text-primary" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64" onClick={(e) => e.stopPropagation()}>
            <DropdownMenuItem onSelect={() => handleExportSelect('json')}>
              <div className="flex flex-col">
                <span>{intl.formatMessage(i18n.exportAsJson)}</span>
              </div>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => handleExportSelect('markdown')}>
              <div className="flex flex-col">
                <span>{intl.formatMessage(i18n.exportAsMarkdown)}</span>
              </div>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Card>
  );
});

const SessionSkeleton = React.memo(function SessionSkeleton({ variant }: { variant: number }) {
  const titleWidths = ['w-3/4', 'w-2/3', 'w-4/5', 'w-1/2'];
  const pathWidths = ['w-16', 'w-14', 'w-20', 'w-12'];

  return (
    <Card className="session-skeleton flex h-full flex-col gap-0 rounded-lg px-3 py-2.5">
      <Skeleton className={`h-4 ${titleWidths[variant % titleWidths.length]}`} />
      <div className="mt-1 flex items-center gap-3">
        <Skeleton className="h-3 w-16" />
        <Skeleton className={`h-3 ${pathWidths[variant % pathWidths.length]}`} />
      </div>
    </Card>
  );
});

SessionSkeleton.displayName = 'SessionSkeleton';

const SessionListView: React.FC<SessionListViewProps> = React.memo(
  ({ onSelectSession, embedded = false }) => {
  const intl = useIntl();
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [isPrefetchingSessions, setIsPrefetchingSessions] = useState(false);
  const [dateGroups, setDateGroups] = useState<DateGroup[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showSkeleton, setShowSkeleton] = useState(true);
  const [showContent, setShowContent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [backgroundJobCounts, setBackgroundJobCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    let cancelled = false;
    const countActive = (jobs: Array<{ status: string }>) =>
      jobs.filter((job) => job.status === 'running' || job.status === 'stopping').length;
    const load = async () => {
      try {
        const sessionsWithJobs = await acpListAllBackgroundJobs();
        if (cancelled) return;
        const counts: Record<string, number> = {};
        for (const entry of sessionsWithJobs) {
          const active = countActive(entry.jobs);
          if (active > 0) counts[entry.sessionId] = active;
        }
        setBackgroundJobCounts(counts);
      } catch {
        // ACP is not connected yet.
      }
    };
    void load();
    const onUpdated = (event: Event) => {
      const detail = (
        event as CustomEvent<{ sessionId: string; jobs: Array<{ status: string }> }>
      ).detail;
      if (!detail?.sessionId) return;
      const active = countActive(detail.jobs);
      setBackgroundJobCounts((prev) => {
        const next = { ...prev };
        if (active > 0) next[detail.sessionId] = active;
        else delete next[detail.sessionId];
        return next;
      });
    };
    window.addEventListener('goose:background-jobs-updated', onUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('goose:background-jobs-updated', onUpdated);
    };
  }, []);

  const [visibleGroupsCount, setVisibleGroupsCount] = useState(15);
  const [isScheduledExpanded, setIsScheduledExpanded] = useState(false);

  // Edit modal state
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingSession, setEditingSession] = useState<SessionListItem | null>(null);

  // Delete confirmation modal state
  const [showDeleteConfirmation, setShowDeleteConfirmation] = useState(false);
  const [sessionToDelete, setSessionToDelete] = useState<SessionListItem | null>(null);

  const [includeAcpSessions, setIncludeAcpSessions] = useState(
    () => localStorage.getItem(INCLUDE_ACP_SESSIONS_KEY) === 'true'
  );
  const includeAcpSessionsRef = useRef(includeAcpSessions);
  includeAcpSessionsRef.current = includeAcpSessions;

  // Search state for debouncing
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebounce(searchTerm, 300); // 300ms debounce
  const debouncedSearchTermRef = useRef(debouncedSearchTerm);
  debouncedSearchTermRef.current = debouncedSearchTerm;

  const containerRef = useRef<HTMLDivElement>(null);
  const loadGenerationRef = useRef(0);
  const hasLoadedRef = useRef(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const memoizedAllDateGroups = useMemo(() => {
    if (sessions.length > 0) {
      return groupSessionsByDate(sessions);
    }
    return [];
  }, [sessions]);

  const activeDateGroups = useMemo(() => {
    return debouncedSearchTerm.length > 0 ? memoizedAllDateGroups : dateGroups;
  }, [debouncedSearchTerm, memoizedAllDateGroups, dateGroups]);

  const visibleDateGroups = useMemo(() => {
    return activeDateGroups.slice(0, visibleGroupsCount);
  }, [activeDateGroups, visibleGroupsCount]);

  const previousSearchTermRef = useRef('');
  useEffect(() => {
    const wasSearching = previousSearchTermRef.current.length > 0;
    const isSearching = debouncedSearchTerm.length > 0;
    previousSearchTermRef.current = debouncedSearchTerm;

    if (isSearching) {
      setVisibleGroupsCount(memoizedAllDateGroups.length);
    } else if (wasSearching) {
      setVisibleGroupsCount(15);
    }
  }, [debouncedSearchTerm, memoizedAllDateGroups.length]);

  const loadRemainingSessionPages = useCallback(
    async (
      initialCursor: string,
      loadId: number,
      keyword: string,
      includeAcp: boolean,
      maxPages = Infinity
    ) => {
      let cursor: string | null = initialCursor;
      let pages = 0;
      setIsPrefetchingSessions(true);

      try {
        while (cursor && pages < maxPages && loadGenerationRef.current === loadId) {
          const resp = await acpListSessions(cursor, { keyword, includeAcp });
          if (loadGenerationRef.current !== loadId) return;

          pages += 1;
          cursor = resp.nextCursor;
          startTransition(() => {
            setSessions((prev) => {
              const seen = new Set(prev.map((s) => s.id));
              return [...prev, ...resp.sessions.filter((s) => !seen.has(s.id))];
            });
          });
        }
      } catch (err) {
        console.error('Failed to load remaining sessions:', err);
      } finally {
        if (loadGenerationRef.current === loadId) {
          setIsPrefetchingSessions(false);
        }
      }
    },
    []
  );

  const loadSessions = useCallback(
    async (
      keyword: string = debouncedSearchTermRef.current,
      includeAcp: boolean = includeAcpSessionsRef.current
    ) => {
      const loadId = loadGenerationRef.current + 1;
      loadGenerationRef.current = loadId;
      // Only show the skeleton on the first load; subsequent loads (e.g. typing a
      // search keyword) update the list in place without flashing the skeleton.
      const isFirstLoad = !hasLoadedRef.current;
      setIsPrefetchingSessions(false);
      setError(null);
      if (isFirstLoad) {
        setIsLoading(true);
        setShowSkeleton(true);
        setShowContent(false);
      }
      try {
        const resp = await acpListSessions(undefined, { keyword, includeAcp });
        if (loadGenerationRef.current !== loadId) return;
        hasLoadedRef.current = true;

        startTransition(() => {
          setSessions(resp.sessions);
        });

        if (resp.nextCursor) {
          // 搜索时只预取有限页：每次按键都翻完所有匹配页会拖慢输入反馈。
          void loadRemainingSessionPages(
            resp.nextCursor,
            loadId,
            keyword,
            includeAcp,
            keyword ? 5 : Infinity
          );
        }
      } catch (err) {
        if (loadGenerationRef.current !== loadId) return;

        console.error('Failed to load sessions:', err);
        setError('Failed to load sessions. Please try again later.');
        setSessions([]);
      } finally {
        if (loadGenerationRef.current === loadId && isFirstLoad) {
          setIsLoading(false);
        }
      }
    },
    [loadRemainingSessionPages]
  );

  const handleScroll = useCallback(
    (target: HTMLDivElement) => {
      const { scrollTop, scrollHeight, clientHeight } = target;
      const threshold = 200;

      if (scrollHeight - scrollTop - clientHeight >= threshold) return;

      if (visibleGroupsCount < activeDateGroups.length) {
        setVisibleGroupsCount((prev) => Math.min(prev + 5, activeDateGroups.length));
      }
    },
    [visibleGroupsCount, activeDateGroups.length]
  );

  useEffect(() => {
    loadSessions(debouncedSearchTerm, includeAcpSessions);
    return () => {
      // Bump the generation so any in-flight load for the previous keyword is discarded.
      loadGenerationRef.current += 1;
    };
  }, [loadSessions, debouncedSearchTerm, includeAcpSessions]);

  // Timing logic to prevent flicker between skeleton and content on initial load
  useEffect(() => {
    if (!isLoading && showSkeleton) {
      setShowSkeleton(false);
      // Use startTransition for non-blocking content show
      startTransition(() => {
        setTimeout(() => {
          setShowContent(true);
        }, 10);
      });
    }
    return () => void 0;
  }, [isLoading, showSkeleton]);

  const { humanSessions, scheduledSessions } = useMemo(() => {
    const human: SessionListItem[] = [];
    const scheduled: SessionListItem[] = [];
    for (const s of sessions) {
      if (s.sessionType === 'scheduled') {
        scheduled.push(s);
      } else {
        human.push(s);
      }
    }
    return { humanSessions: human, scheduledSessions: scheduled };
  }, [sessions]);

  const memoizedDateGroups = useMemo(() => {
    if (humanSessions.length > 0) {
      return groupSessionsByDate(humanSessions);
    }
    return [];
  }, [humanSessions]);

  const memoizedScheduledDateGroups = useMemo(() => {
    if (scheduledSessions.length > 0) {
      return groupSessionsByDate(scheduledSessions);
    }
    return [];
  }, [scheduledSessions]);

  // Update date groups when filtered sessions change
  useEffect(() => {
    startTransition(() => {
      setDateGroups(memoizedDateGroups);
    });
  }, [memoizedDateGroups]);

  // Handle immediate search input (updates search term for debouncing).
  const handleSearch = useCallback((term: string) => {
    setSearchTerm(term);
  }, []);

  const handleIncludeAcpSessionsChange = useCallback((checked: boolean) => {
    localStorage.setItem(INCLUDE_ACP_SESSIONS_KEY, String(checked));
    setIncludeAcpSessions(checked);
  }, []);

  // Handle modal close
  const handleModalClose = useCallback(() => {
    setShowEditModal(false);
    setEditingSession(null);
  }, []);

  const handleModalSave = useCallback(async (sessionId: string, newDescription: string) => {
    // Update state immediately for optimistic UI
    setSessions((prevSessions) =>
      prevSessions.map((s) =>
        s.id === sessionId ? { ...s, name: newDescription, user_set_name: true } : s
      )
    );
    window.dispatchEvent(
      new CustomEvent(AppEvents.SESSION_RENAMED, {
        detail: { sessionId, newName: newDescription, userInitiated: true },
      })
    );
  }, []);

  const handleEditSession = useCallback((session: SessionListItem) => {
    setEditingSession(session);
    setShowEditModal(true);
  }, []);

  const handleDeleteSession = useCallback((session: SessionListItem) => {
    setSessionToDelete(session);
    setShowDeleteConfirmation(true);
  }, []);

  const handleDuplicateSession = useCallback(
    async (session: SessionListItem) => {
      try {
        await acpForkSession(session.id);
        toast.success(intl.formatMessage(i18n.duplicateSuccess, { name: session.name }));
        window.dispatchEvent(new CustomEvent(AppEvents.SESSION_CREATED));
        await loadSessions();
      } catch (error) {
        console.error('Error duplicating session:', error);
        toast.error(
          intl.formatMessage(i18n.duplicateFailed, { error: errorMessage(error, 'Unknown error') })
        );
      }
    },
    [loadSessions, intl]
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!sessionToDelete) return;

    setShowDeleteConfirmation(false);
    const sessionToDeleteId = sessionToDelete.id;
    const sessionName = sessionToDelete.name;
    setSessionToDelete(null);

    try {
      await acpDeleteSession(sessionToDeleteId);
      toast.success(intl.formatMessage(i18n.deleteSuccess));
      window.dispatchEvent(
        new CustomEvent(AppEvents.SESSION_DELETED, { detail: { sessionId: sessionToDeleteId } })
      );
      cancelAcpPermissionRequestsForSession(sessionToDeleteId);
      cancelAcpElicitationRequestsForSession(sessionToDeleteId);
      acpChatSessionActions.deleteSnapshot(sessionToDeleteId);
    } catch (error) {
      console.error('Error deleting session:', error);
      toast.error(
        intl.formatMessage(i18n.deleteFailed, {
          name: sessionName,
          error: errorMessage(error, 'Unknown error'),
        })
      );
    }
    await loadSessions();
  }, [sessionToDelete, loadSessions, intl]);

  const handleCancelDelete = useCallback(() => {
    setShowDeleteConfirmation(false);
    setSessionToDelete(null);
  }, []);

  const handleExportSession = useCallback(
    async (session: SessionListItem, format: SessionExportFormat) => {
      try {
        const data = await acpExportSession(session.id, format);
        const isMarkdown = format === 'markdown';
        const blob = new Blob([data], {
          type: isMarkdown ? 'text/markdown' : 'application/json',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${session.name}.${isMarkdown ? 'md' : 'json'}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        toast.success(intl.formatMessage(i18n.exportSuccess));
      } catch (error) {
        toast.error(
          intl.formatMessage(i18n.exportFailed, { error: errorMessage(error, 'Unknown error') })
        );
      }
    },
    [intl]
  );

  const handleImportClick = useCallback(async () => {
    const native = window.electron?.selectImportSessionFile;
    if (typeof native === 'function') {
      try {
        const result = await native();
        if (!result) return;
        if (result.error) {
          toast.error(intl.formatMessage(i18n.importFailed, { error: result.error }));
          return;
        }
        await acpImportSession(result.contents);
        toast.success(intl.formatMessage(i18n.importSuccess));
        window.dispatchEvent(new CustomEvent(AppEvents.SESSION_CREATED));
        await loadSessions();
      } catch (error) {
        toast.error(
          intl.formatMessage(i18n.importFailed, { error: errorMessage(error, 'Unknown error') })
        );
      }
      return;
    }
    // Fallback for non-Electron contexts (tests, web build).
    fileInputRef.current?.click();
  }, [intl, loadSessions]);

  const handleImportSession = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      try {
        const json = await file.text();
        await acpImportSession(json);

        toast.success(intl.formatMessage(i18n.importSuccess));
        window.dispatchEvent(new CustomEvent(AppEvents.SESSION_CREATED));
        await loadSessions();
      } catch (error) {
        toast.error(intl.formatMessage(i18n.importFailed, { error: String(error) }));
      } finally {
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      }
    },
    [loadSessions, intl]
  );

  const handleOpenInNewWindow = useCallback((session: SessionListItem, e: React.MouseEvent) => {
    e.stopPropagation();
    window.electron.createChatWindow({
      dir: session.workingDir,
      resumeSessionId: session.id,
      viewType: 'pair',
    });
  }, []);

  const renderActualContent = () => {
    if (error) {
      return (
        <div className="flex flex-col items-center justify-center h-full text-text-secondary">
          <AlertCircle className="h-12 w-12 text-text-danger mb-4" />
          <p className="text-lg mb-2">{intl.formatMessage(i18n.errorLoading)}</p>
          <p className="text-sm text-center mb-4">{error}</p>
          <Button onClick={() => loadSessions(debouncedSearchTerm)} variant="default">
            {intl.formatMessage(i18n.tryAgain)}
          </Button>
        </div>
      );
    }

    if (sessions.length === 0) {
      // `sessions` holds the keyword-filtered set, so an empty result while searching
      // means "no matches" rather than "no sessions at all".
      if (debouncedSearchTerm) {
        return (
          <div className="flex flex-col items-center justify-center h-full text-text-secondary mt-4">
            <MessageSquareText className="h-12 w-12 mb-4" />
            <p className="text-lg mb-2">{intl.formatMessage(i18n.noMatching)}</p>
            <p className="text-sm">{intl.formatMessage(i18n.noMatchingDesc)}</p>
          </div>
        );
      }
      return (
        <div className="flex flex-col justify-center h-full text-text-secondary">
          <MessageSquareText className="h-12 w-12 mb-4" />
          <p className="text-lg mb-2">{intl.formatMessage(i18n.noSessions)}</p>
          <p className="text-sm">{intl.formatMessage(i18n.noSessionsDesc)}</p>
        </div>
      );
    }

    return (
      <div className="space-y-6">
        {visibleDateGroups.map((group) => (
          <div key={group.label} className="space-y-2">
            <div className="sticky top-0 z-10 bg-background-primary/95 backdrop-blur-sm">
              <h2 className="text-sm font-medium text-text-secondary">{group.label}</h2>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-2">
              {group.sessions.map((session) => (
                <SessionItem
                  key={session.id}
                  session={session}
                  backgroundJobCount={backgroundJobCounts[session.id]}
                  onSelectSession={onSelectSession}
                  onEditClick={handleEditSession}
                  onDuplicateClick={handleDuplicateSession}
                  onDeleteClick={handleDeleteSession}
                  onExportClick={handleExportSession}
                  onOpenInNewWindow={handleOpenInNewWindow}
                />
              ))}
            </div>
          </div>
        ))}

        {!debouncedSearchTerm &&
          visibleGroupsCount >= activeDateGroups.length &&
          memoizedScheduledDateGroups.length > 0 && (
            <div className="space-y-4">
              <button
                onClick={() => setIsScheduledExpanded((v) => !v)}
                aria-expanded={isScheduledExpanded}
                aria-controls="scheduled-job-sessions"
                className="sticky top-0 z-10 w-full flex items-center justify-between bg-background-primary/95 backdrop-blur-sm py-2 px-1 rounded-lg hover:bg-background-secondary transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-text-secondary" />
                  <h2 className="text-text-secondary font-medium">
                    {intl.formatMessage(i18n.scheduledJobs)}
                  </h2>
                  <span className="text-xs text-text-tertiary bg-background-secondary px-2 py-0.5 rounded-full">
                    {intl.formatMessage(i18n.scheduledJobsCount, {
                      count: scheduledSessions.length,
                    })}
                  </span>
                </div>
                {isScheduledExpanded ? (
                  <ChevronDown className="w-4 h-4 text-text-secondary" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-text-secondary" />
                )}
              </button>

              {isScheduledExpanded && (
                <div id="scheduled-job-sessions" className="space-y-8">
                  {memoizedScheduledDateGroups.map((group) => (
                    <div key={group.label} className="space-y-4">
                      <div className="sticky top-0 z-10 bg-background-primary/95 backdrop-blur-sm">
                        <h2 className="text-text-secondary">{group.label}</h2>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-2">
                        {group.sessions.map((session) => (
                          <SessionItem
                            key={session.id}
                            session={session}
                            backgroundJobCount={backgroundJobCounts[session.id]}
                            onSelectSession={onSelectSession}
                            onEditClick={handleEditSession}
                            onDuplicateClick={handleDuplicateSession}
                            onDeleteClick={handleDeleteSession}
                            onExportClick={handleExportSession}
                            onOpenInNewWindow={handleOpenInNewWindow}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

        {isPrefetchingSessions && (
          <div className="flex justify-center py-8">
            <div className="flex items-center space-x-2 text-text-secondary">
              <div className="animate-spin rounded-full h-4 w-4 border-b-2"></div>
              <span>{intl.formatMessage(i18n.loadingMore)}</span>
            </div>
          </div>
        )}
      </div>
    );
  };

  const Shell: React.ElementType = embedded ? React.Fragment : MainPanelLayout;

  return (
    <>
      <Shell>
        <div className={cn('flex flex-col min-h-0', embedded ? 'h-full w-full' : 'flex-1')}>
          {embedded ? (
            <div className="flex flex-wrap items-center justify-end gap-3 pb-3">
              <label className="flex items-center gap-2 text-sm text-text-secondary cursor-pointer w-fit">
                <Switch
                  variant="mono"
                  checked={includeAcpSessions}
                  onCheckedChange={handleIncludeAcpSessionsChange}
                />
                {intl.formatMessage(i18n.includeAcpSessions)}
              </label>
              <Button
                onClick={handleImportClick}
                variant="outline"
                size="sm"
                className="flex items-center gap-2"
              >
                <Upload className="w-4 h-4" />
                {intl.formatMessage(i18n.importSession)}
              </Button>
            </div>
          ) : (
            <div className="bg-background-primary px-8 pb-6 pt-10">
              <div className="flex flex-col page-transition">
                <div className="flex justify-between items-center mb-1">
                  <h1 className="text-2xl font-semibold tracking-tight text-text-primary">
                    {intl.formatMessage(i18n.chatHistory)}
                  </h1>
                  <div className="flex items-center gap-2">
                    <Button
                      onClick={handleImportClick}
                      variant="outline"
                      size="sm"
                      className="flex items-center gap-2"
                    >
                      <Upload className="w-4 h-4" />
                      {intl.formatMessage(i18n.importSession)}
                    </Button>
                  </div>
                </div>
                <p className="text-sm text-text-secondary mb-4">
                  {intl.formatMessage(i18n.chatHistoryDesc, { shortcut: getSearchShortcutText() })}
                </p>
                <label className="flex items-center gap-2 text-sm text-text-secondary mb-4 cursor-pointer w-fit">
                  <Switch
                    variant="mono"
                    checked={includeAcpSessions}
                    onCheckedChange={handleIncludeAcpSessionsChange}
                  />
                  {intl.formatMessage(i18n.includeAcpSessions)}
                </label>
              </div>
            </div>
          )}

          <div className="flex-1 min-h-0 relative">
            <ScrollArea handleScroll={handleScroll} className="h-full" data-search-scroll-area>
              <div ref={containerRef} className="h-full relative px-8">
                <SearchView
                  onSearch={handleSearch}
                  className="relative"
                  placeholder={intl.formatMessage(i18n.searchPlaceholder)}
                  showCaseSensitive={false}
                  showNavigation={false}
                  highlightMatches={false}
                >
                  {/* Skeleton layer - always rendered but conditionally visible */}
                  <div
                    className={`absolute inset-0 transition-opacity duration-300 ${
                      isLoading || showSkeleton
                        ? 'opacity-100 z-10'
                        : 'opacity-0 z-0 pointer-events-none'
                    }`}
                  >
                    <div className="space-y-8">
                      {/* Today section */}
                      <div className="space-y-4">
                        <Skeleton className="h-6 w-16" />
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-2">
                          <SessionSkeleton variant={0} />
                          <SessionSkeleton variant={1} />
                          <SessionSkeleton variant={2} />
                          <SessionSkeleton variant={3} />
                          <SessionSkeleton variant={0} />
                        </div>
                      </div>

                      {/* Yesterday section */}
                      <div className="space-y-4">
                        <Skeleton className="h-6 w-20" />
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-2">
                          <SessionSkeleton variant={1} />
                          <SessionSkeleton variant={2} />
                          <SessionSkeleton variant={3} />
                          <SessionSkeleton variant={0} />
                          <SessionSkeleton variant={1} />
                          <SessionSkeleton variant={2} />
                        </div>
                      </div>

                      {/* Additional section */}
                      <div className="space-y-4">
                        <Skeleton className="h-6 w-24" />
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-2">
                          <SessionSkeleton variant={3} />
                          <SessionSkeleton variant={0} />
                          <SessionSkeleton variant={1} />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Content layer - always rendered but conditionally visible */}
                  <div
                    className={`relative transition-opacity duration-300 ${
                      showContent ? 'opacity-100 z-10' : 'opacity-0 z-0'
                    }`}
                  >
                    {renderActualContent()}
                  </div>
                </SearchView>
              </div>
            </ScrollArea>
          </div>
        </div>
      </Shell>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.jsonl,application/json,application/x-ndjson"
        onChange={handleImportSession}
        className="hidden"
      />

      <EditSessionModal
        session={editingSession}
        isOpen={showEditModal}
        onClose={handleModalClose}
        onSave={handleModalSave}
      />

      <ConfirmationModal
        isOpen={showDeleteConfirmation}
        title={intl.formatMessage(i18n.deleteTitle)}
        message={intl.formatMessage(i18n.deleteMessage, { name: sessionToDelete?.name ?? '' })}
        confirmLabel={intl.formatMessage(i18n.deleteTitle)}
        cancelLabel={intl.formatMessage(i18n.cancel)}
        confirmVariant="destructive"
        onConfirm={handleConfirmDelete}
        onCancel={handleCancelDelete}
      />
    </>
  );
  }
);

SessionListView.displayName = 'SessionListView';

export default SessionListView;
