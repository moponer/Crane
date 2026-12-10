import React, { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { ScheduledJobDto } from '@aaif/goose-acp-client';
import {
  acpListSchedules,
  acpCreateSchedule,
  acpDeleteSchedule,
  acpPauseSchedule,
  acpUnpauseSchedule,
  acpUpdateSchedule,
  acpKillRunningJob,
  acpInspectRunningJob,
} from '../../acp/schedules';
import { scheduleRecipe } from '../../recipe/recipe_management';
import { FeaturePage, useEmbeddedPage } from '../ui/feature-page';
import { ListRow } from '../ui/list-row';
import { Badge } from '../ui/badge';
import { EmptyState, LoadingState } from '../ui/state';
import { Button } from '../ui/button';
import { TrashIcon } from '../icons/TrashIcon';
import {
  Clock,
  Plus,
  RefreshCw,
  Pause,
  Play,
  Edit,
  Square,
  Eye,
  CircleDotDashed,
  ArrowRight,
  FileUp,
} from 'lucide-react';
import { NewSchedulePayload, ScheduleModal } from './ScheduleModal';
import ScheduleDetailView from './ScheduleDetailView';
import { toastError, toastSuccess } from '../../toasts';
import cronstrue from 'cronstrue';
import { formatToLocalDateWithTimezone } from '../../utils/date';
import { errorMessage } from '../../utils/conversionUtils';
import { ViewOptions } from '../../utils/navigationUtils';
import { trackScheduleCreated, trackScheduleDeleted, getErrorType } from '../../utils/analytics';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  running: { id: 'schedulesView.running', defaultMessage: 'Running' },
  paused: { id: 'schedulesView.paused', defaultMessage: 'Paused' },
  lastRun: { id: 'schedulesView.lastRun', defaultMessage: 'Last run: {date}' },
  edit: { id: 'schedulesView.edit', defaultMessage: 'Edit' },
  deleteSchedule: { id: 'schedulesView.deleteSchedule', defaultMessage: 'Delete schedule' },
  resume: { id: 'schedulesView.resume', defaultMessage: 'Resume' },
  pause: { id: 'schedulesView.pause', defaultMessage: 'Pause' },
  inspect: { id: 'schedulesView.inspect', defaultMessage: 'Inspect' },
  kill: { id: 'schedulesView.kill', defaultMessage: 'Kill' },
  scheduler: { id: 'schedulesView.scheduler', defaultMessage: 'Scheduler' },
  refreshing: { id: 'schedulesView.refreshing', defaultMessage: 'Refreshing...' },
  refresh: { id: 'schedulesView.refresh', defaultMessage: 'Refresh' },
  goToWorkflows: { id: 'schedulesView.goToWorkflows', defaultMessage: 'Add from Workflows' },
  addFromFileOrLink: {
    id: 'schedulesView.addFromFileOrLink',
    defaultMessage: 'From YAML or link',
  },
  description: {
    id: 'schedulesView.description',
    defaultMessage:
      'Schedules are the run times of workflows. Add one from the Workflows list; this page shows and manages how they run.',
  },
  errorPrefix: { id: 'schedulesView.errorPrefix', defaultMessage: 'Error: {error}' },
  noSchedules: { id: 'schedulesView.noSchedules', defaultMessage: 'No schedules yet' },
  noSchedulesDescription: {
    id: 'schedulesView.noSchedulesDescription',
    defaultMessage:
      'A schedule belongs to a workflow. Pick a workflow and give it a time, or start from a YAML file or deep link.',
  },
  loadingSchedules: {
    id: 'schedulesView.loadingSchedules',
    defaultMessage: 'Loading schedules...',
  },
  scheduleUpdated: { id: 'schedulesView.scheduleUpdated', defaultMessage: 'Schedule Updated' },
  scheduleUpdatedMsg: {
    id: 'schedulesView.scheduleUpdatedMsg',
    defaultMessage: 'Successfully updated schedule "{id}"',
  },
  confirmDelete: {
    id: 'schedulesView.confirmDelete',
    defaultMessage: 'Remove schedule "{id}"? The recipe will be kept.',
  },
  schedulePaused: { id: 'schedulesView.schedulePaused', defaultMessage: 'Schedule Paused' },
  schedulePausedMsg: {
    id: 'schedulesView.schedulePausedMsg',
    defaultMessage: 'Successfully paused schedule "{id}"',
  },
  pauseError: { id: 'schedulesView.pauseError', defaultMessage: 'Pause Schedule Error' },
  scheduleUnpaused: { id: 'schedulesView.scheduleUnpaused', defaultMessage: 'Schedule Unpaused' },
  scheduleUnpausedMsg: {
    id: 'schedulesView.scheduleUnpausedMsg',
    defaultMessage: 'Successfully unpaused schedule "{id}"',
  },
  unpauseError: { id: 'schedulesView.unpauseError', defaultMessage: 'Unpause Schedule Error' },
  jobKilled: { id: 'schedulesView.jobKilled', defaultMessage: 'Job Killed' },
  killError: { id: 'schedulesView.killError', defaultMessage: 'Kill Job Error' },
  jobInspection: { id: 'schedulesView.jobInspection', defaultMessage: 'Job Inspection' },
  inspectNoInfo: {
    id: 'schedulesView.inspectNoInfo',
    defaultMessage: 'No detailed information available for this job',
  },
  inspectError: { id: 'schedulesView.inspectError', defaultMessage: 'Inspect Job Error' },
});

const ScheduleRow: React.FC<{
  job: ScheduledJobDto;
  onNavigateToDetail: (id: string) => void;
  onEdit: (job: ScheduledJobDto) => void;
  onPause: (id: string) => void;
  onUnpause: (id: string) => void;
  onKill: (id: string) => void;
  onInspect: (id: string) => void;
  onDelete: (id: string) => void;
  actionInProgress: boolean;
}> = ({
  job,
  onNavigateToDetail,
  onEdit,
  onPause,
  onUnpause,
  onKill,
  onInspect,
  onDelete,
  actionInProgress,
}) => {
  const intl = useIntl();
  let readableCron: string;
  try {
    readableCron = cronstrue.toString(job.cron);
  } catch {
    readableCron = job.cron;
  }

  const formattedLastRun = formatToLocalDateWithTimezone(job.lastRun);

  return (
    <ListRow
      showActions="always"
      onClick={() => onNavigateToDetail(job.id)}
      icon={<Clock className="size-4" />}
      title={job.id}
      badges={
        <>
          {job.currentlyRunning && (
            <Badge tone="success" dot>
              {intl.formatMessage(i18n.running)}
            </Badge>
          )}
          {job.paused && <Badge tone="warning">{intl.formatMessage(i18n.paused)}</Badge>}
        </>
      }
      subtitle={readableCron}
      meta={<span>{intl.formatMessage(i18n.lastRun, { date: formattedLastRun })}</span>}
      actions={
        <>
          {!job.currentlyRunning && (
            <>
              <Button
                onClick={() => onEdit(job)}
                disabled={actionInProgress}
                variant="outline"
                size="sm"
              >
                <Edit className="size-4" />
                {intl.formatMessage(i18n.edit)}
              </Button>
              <Button
                onClick={() => (job.paused ? onUnpause(job.id) : onPause(job.id))}
                disabled={actionInProgress}
                variant="ghost"
                size="sm"
                aria-label={
                  job.paused ? intl.formatMessage(i18n.resume) : intl.formatMessage(i18n.pause)
                }
              >
                {job.paused ? <Play className="size-4" /> : <Pause className="size-4" />}
              </Button>
            </>
          )}
          {job.currentlyRunning && (
            <>
              <Button
                onClick={() => onInspect(job.id)}
                disabled={actionInProgress}
                variant="ghost"
                size="sm"
                aria-label={intl.formatMessage(i18n.inspect)}
              >
                <Eye className="size-4" />
              </Button>
              <Button
                onClick={() => onKill(job.id)}
                disabled={actionInProgress}
                variant="ghost"
                size="sm"
                aria-label={intl.formatMessage(i18n.kill)}
                className="text-text-danger hover:bg-background-danger/10 hover:text-text-danger"
              >
                <Square className="size-4" />
              </Button>
            </>
          )}
          <Button
            onClick={() => onDelete(job.id)}
            disabled={actionInProgress}
            variant="ghost"
            size="sm"
            aria-label={intl.formatMessage(i18n.deleteSchedule)}
            className="text-text-danger hover:bg-background-danger/10 hover:text-text-danger"
          >
            <TrashIcon className="size-4" />
          </Button>
        </>
      }
    />
  );
};

const SchedulesView = () => {
  const intl = useIntl();
  const location = useLocation();
  const navigate = useNavigate();
  // 嵌在聚合页 Tab 里时，操作按钮已经提到内容区顶部，空状态不再重复一遍。
  const embedded = useEmbeddedPage();
  const [schedules, setSchedules] = useState<ScheduledJobDto[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [submitApiError, setSubmitApiError] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<ScheduledJobDto | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [pendingDeepLink, setPendingDeepLink] = useState<string | null>(null);
  const [actionsInProgress, setActionsInProgress] = useState<Set<string>>(new Set());
  const [viewingScheduleId, setViewingScheduleId] = useState<string | null>(null);

  const fetchSchedules = async () => {
    setIsLoading(true);
    setApiError(null);
    try {
      const fetchedSchedules = await acpListSchedules();
      setSchedules(fetchedSchedules);
    } catch (error) {
      console.error('Failed to fetch schedules:', error);
      setApiError(errorMessage(error, 'An unknown error occurred while fetching schedules.'));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (viewingScheduleId === null) {
      fetchSchedules();

      const locationState = location.state as ViewOptions | null;
      if (locationState?.pendingScheduleDeepLink) {
        setPendingDeepLink(locationState.pendingScheduleDeepLink);
        setIsModalOpen(true);
        window.history.replaceState({}, document.title);
      }
    }
  }, [viewingScheduleId, location.state]);

  useEffect(() => {
    if (viewingScheduleId !== null || actionsInProgress.size > 0) return;

    const intervalId = setInterval(() => {
      if (viewingScheduleId === null && !isRefreshing && !isLoading && !isSubmitting) {
        fetchSchedules();
      }
    }, 15000);

    return () => clearInterval(intervalId);
  }, [viewingScheduleId, isRefreshing, isLoading, isSubmitting, actionsInProgress.size]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await fetchSchedules();
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleModalSubmit = async (payload: NewSchedulePayload | string) => {
    setIsSubmitting(true);
    setSubmitApiError(null);
    try {
      if (editingSchedule) {
        await acpUpdateSchedule(editingSchedule.id, payload as string);
        toastSuccess({
          title: intl.formatMessage(i18n.scheduleUpdated),
          msg: intl.formatMessage(i18n.scheduleUpdatedMsg, { id: editingSchedule.id }),
        });
      } else {
        const newPayload = payload as NewSchedulePayload;
        if (newPayload.sourceType === 'saved') {
          await scheduleRecipe(newPayload.recipeId, newPayload.cron);
        } else {
          await acpCreateSchedule({
            id: newPayload.id,
            recipe: newPayload.recipe,
            cron: newPayload.cron,
          });
        }
        trackScheduleCreated(newPayload.sourceType, true);
      }
      await fetchSchedules();
      setIsModalOpen(false);
      setEditingSchedule(null);
    } catch (error) {
      console.error('Failed to save schedule:', error);
      const errorMsg = errorMessage(error, 'Unknown error saving schedule.');
      setSubmitApiError(errorMsg);

      if (!editingSchedule) {
        const failedSourceType =
          typeof payload === 'object' && payload && 'sourceType' in payload
            ? payload.sourceType
            : pendingDeepLink
              ? 'deeplink'
              : 'file';
        trackScheduleCreated(failedSourceType, false, getErrorType(error));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteSchedule = async (id: string) => {
    if (!window.confirm(intl.formatMessage(i18n.confirmDelete, { id }))) return;

    setActionsInProgress((prev) => new Set(prev).add(id));
    if (viewingScheduleId === id) setViewingScheduleId(null);
    setApiError(null);

    try {
      await acpDeleteSchedule(id);
      trackScheduleDeleted(true);
      await fetchSchedules();
    } catch (error) {
      console.error(`Failed to remove schedule "${id}":`, error);
      const errorMsg = errorMessage(error, `Unknown error removing schedule "${id}".`);
      setApiError(errorMsg);
      trackScheduleDeleted(false, getErrorType(error));
    } finally {
      setActionsInProgress((prev) => {
        const newSet = new Set(prev);
        newSet.delete(id);
        return newSet;
      });
    }
  };

  const handlePauseSchedule = async (id: string) => {
    setActionsInProgress((prev) => new Set(prev).add(id));
    setApiError(null);

    try {
      await acpPauseSchedule(id);
      toastSuccess({
        title: intl.formatMessage(i18n.schedulePaused),
        msg: intl.formatMessage(i18n.schedulePausedMsg, { id }),
      });
      await fetchSchedules();
    } catch (error) {
      console.error(`Failed to pause schedule "${id}":`, error);
      const errorMsg = errorMessage(error, `Unknown error pausing "${id}".`);
      setApiError(errorMsg);
      toastError({
        title: intl.formatMessage(i18n.pauseError),
        msg: errorMsg,
      });
    } finally {
      setActionsInProgress((prev) => {
        const newSet = new Set(prev);
        newSet.delete(id);
        return newSet;
      });
    }
  };

  const handleUnpauseSchedule = async (id: string) => {
    setActionsInProgress((prev) => new Set(prev).add(id));
    setApiError(null);

    try {
      await acpUnpauseSchedule(id);
      toastSuccess({
        title: intl.formatMessage(i18n.scheduleUnpaused),
        msg: intl.formatMessage(i18n.scheduleUnpausedMsg, { id }),
      });
      await fetchSchedules();
    } catch (error) {
      console.error(`Failed to unpause schedule "${id}":`, error);
      const errorMsg = errorMessage(error, `Unknown error unpausing "${id}".`);
      setApiError(errorMsg);
      toastError({
        title: intl.formatMessage(i18n.unpauseError),
        msg: errorMsg,
      });
    } finally {
      setActionsInProgress((prev) => {
        const newSet = new Set(prev);
        newSet.delete(id);
        return newSet;
      });
    }
  };

  const handleKillRunningJob = async (id: string) => {
    setActionsInProgress((prev) => new Set(prev).add(id));
    setApiError(null);

    try {
      const result = await acpKillRunningJob(id);
      toastSuccess({
        title: intl.formatMessage(i18n.jobKilled),
        msg: result.message,
      });
      await fetchSchedules();
    } catch (error) {
      console.error(`Failed to kill running job "${id}":`, error);
      const errorMsg = errorMessage(error, `Unknown error killing job "${id}".`);
      setApiError(errorMsg);
      toastError({
        title: intl.formatMessage(i18n.killError),
        msg: errorMsg,
      });
    } finally {
      setActionsInProgress((prev) => {
        const newSet = new Set(prev);
        newSet.delete(id);
        return newSet;
      });
    }
  };

  const handleInspectRunningJob = async (id: string) => {
    setActionsInProgress((prev) => new Set(prev).add(id));
    setApiError(null);

    try {
      const result = await acpInspectRunningJob(id);
      if (result.sessionId) {
        const duration = result.runningDurationSeconds
          ? `${Math.floor(result.runningDurationSeconds / 60)}m ${result.runningDurationSeconds % 60}s`
          : 'Unknown';
        toastSuccess({
          title: intl.formatMessage(i18n.jobInspection),
          msg: `Session: ${result.sessionId}\nRunning for: ${duration}`,
        });
      } else {
        toastSuccess({
          title: intl.formatMessage(i18n.jobInspection),
          msg: intl.formatMessage(i18n.inspectNoInfo),
        });
      }
    } catch (error) {
      console.error(`Failed to inspect running job "${id}":`, error);
      const errorMsg = errorMessage(error, `Unknown error inspecting job "${id}".`);
      setApiError(errorMsg);
      toastError({
        title: intl.formatMessage(i18n.inspectError),
        msg: errorMsg,
      });
    } finally {
      setActionsInProgress((prev) => {
        const newSet = new Set(prev);
        newSet.delete(id);
        return newSet;
      });
    }
  };

  const handleNavigateToDetail = (id: string) => {
    setViewingScheduleId(id);
  };

  // 创建计划的唯一主入口在工作流列表：这里只跳转过去，不再就地选已保存的工作流。
  const goToWorkflows = () => {
    navigate('/workflows');
  };

  // 保留旧能力：尚未保存成工作流的 YAML 文件 / crane://recipe 链接仍可直接建计划。
  const openCreateModal = () => {
    setSubmitApiError(null);
    setIsModalOpen(true);
  };

  if (viewingScheduleId) {
    return (
      <ScheduleDetailView
        scheduleId={viewingScheduleId}
        onNavigateBack={() => setViewingScheduleId(null)}
      />
    );
  }

  return (
    <>
      <FeaturePage
        title={intl.formatMessage(i18n.scheduler)}
        description={intl.formatMessage(i18n.description)}
        actions={
          <>
            <Button
              onClick={handleRefresh}
              disabled={isRefreshing || isLoading}
              variant="ghost"
              size="sm"
              className="size-8 p-0"
              aria-label={
                isRefreshing
                  ? intl.formatMessage(i18n.refreshing)
                  : intl.formatMessage(i18n.refresh)
              }
              title={
                isRefreshing
                  ? intl.formatMessage(i18n.refreshing)
                  : intl.formatMessage(i18n.refresh)
              }
            >
              <RefreshCw className={`size-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            </Button>
            <Button onClick={openCreateModal} variant="outline" size="sm">
              <FileUp className="size-4" />
              {intl.formatMessage(i18n.addFromFileOrLink)}
            </Button>
            <Button onClick={goToWorkflows} size="sm">
              <Plus className="size-4" />
              {intl.formatMessage(i18n.goToWorkflows)}
              <ArrowRight className="size-4" />
            </Button>
          </>
        }
      >
        {apiError && (
          <div className="mb-3 rounded-lg bg-background-danger/10 px-3 py-2 text-xs text-text-danger">
            {intl.formatMessage(i18n.errorPrefix, { error: apiError })}
          </div>
        )}

        {isLoading && schedules.length === 0 && (
          <LoadingState variant="spinner" label={intl.formatMessage(i18n.loadingSchedules)} />
        )}

        {!isLoading && !apiError && schedules.length === 0 && (
          <EmptyState
            icon={<CircleDotDashed className="size-5" />}
            title={intl.formatMessage(i18n.noSchedules)}
            description={intl.formatMessage(i18n.noSchedulesDescription)}
            action={
              embedded ? undefined : (
                <div className="flex items-center gap-2">
                  <Button onClick={openCreateModal} variant="outline" size="sm">
                    <FileUp className="size-4" />
                    {intl.formatMessage(i18n.addFromFileOrLink)}
                  </Button>
                  <Button onClick={goToWorkflows} size="sm">
                    <Plus className="size-4" />
                    {intl.formatMessage(i18n.goToWorkflows)}
                    <ArrowRight className="size-4" />
                  </Button>
                </div>
              )
            }
          />
        )}

        {!isLoading && schedules.length > 0 && (
          <div className="flex flex-col gap-0.5 pb-8">
            {schedules.map((job) => (
              <ScheduleRow
                key={job.id}
                job={job}
                onNavigateToDetail={handleNavigateToDetail}
                onEdit={(schedule) => {
                  setEditingSchedule(schedule);
                  setSubmitApiError(null);
                  setIsModalOpen(true);
                }}
                onPause={handlePauseSchedule}
                onUnpause={handleUnpauseSchedule}
                onKill={handleKillRunningJob}
                onInspect={handleInspectRunningJob}
                onDelete={handleDeleteSchedule}
                actionInProgress={actionsInProgress.has(job.id) || isSubmitting}
              />
            ))}
          </div>
        )}
      </FeaturePage>

      <ScheduleModal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingSchedule(null);
          setSubmitApiError(null);
          setPendingDeepLink(null);
        }}
        onSubmit={handleModalSubmit}
        schedule={editingSchedule}
        isLoadingExternally={isSubmitting}
        apiErrorExternally={submitApiError}
        initialDeepLink={pendingDeepLink}
      />
    </>
  );
};

export default SchedulesView;
