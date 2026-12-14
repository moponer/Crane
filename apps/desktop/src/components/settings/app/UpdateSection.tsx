import React, { useState, useEffect } from 'react';
import { Button } from '../../ui/button';
import { Loader2, Download, CheckCircle, AlertCircle } from 'lucide-react';
import { errorMessage } from '../../../utils/conversionUtils';
import { defineMessages, useIntl } from '../../../i18n';

const i18n = defineMessages({
  disableAutoDownload: {
    id: 'updateSection.disableAutoDownload',
    defaultMessage: 'Disable automatic update downloads',
  },
  disableAutoDownloadDesc: {
    id: 'updateSection.disableAutoDownloadDesc',
    defaultMessage:
      'When enabled, Crane will notify you of new versions but will not download them automatically.',
  },
  autoDownloadDisabledByEnv: {
    id: 'updateSection.autoDownloadDisabledByEnv',
    defaultMessage:
      'Automatic downloads are disabled via the CRANE_DISABLE_AUTO_DOWNLOAD environment variable (legacy GOOSE_DISABLE_AUTO_DOWNLOAD is also honored).',
  },
  downloadNow: {
    id: 'updateSection.downloadNow',
    defaultMessage: 'Download Now',
  },
  autoDownloadDisabledNote: {
    id: 'updateSection.autoDownloadDisabledNote',
    defaultMessage: 'Automatic download is disabled. Click "Download Now" to download manually.',
  },
  loading: {
    id: 'updateSection.loading',
    defaultMessage: 'Loading...',
  },
  currentVersion: {
    id: 'updateSection.currentVersion',
    defaultMessage: 'Current version',
  },
  versionAvailable: {
    id: 'updateSection.versionAvailable',
    defaultMessage: '→ {version} available',
  },
  upToDate: {
    id: 'updateSection.upToDate',
    defaultMessage: '(up to date)',
  },
  checkForUpdates: {
    id: 'updateSection.checkForUpdates',
    defaultMessage: 'Check for Updates',
  },
  installAndRestart: {
    id: 'updateSection.installAndRestart',
    defaultMessage: 'Install & Restart',
  },
  checking: {
    id: 'updateSection.checking',
    defaultMessage: 'Checking for updates...',
  },
  downloadingProgress: {
    id: 'updateSection.downloadingProgress',
    defaultMessage: 'Downloading update... {percent}%',
  },
  downloadReady: {
    id: 'updateSection.downloadReady',
    defaultMessage: 'Update downloaded and ready to install!',
  },
  latestVersion: {
    id: 'updateSection.latestVersion',
    defaultMessage: 'You are running the latest version!',
  },
  updateAvailable: {
    id: 'updateSection.updateAvailable',
    defaultMessage: 'Update available!',
  },
  versionIsAvailable: {
    id: 'updateSection.versionIsAvailable',
    defaultMessage: 'Version {version} is available',
  },
  downloadingUpdate: {
    id: 'updateSection.downloadingUpdate',
    defaultMessage: 'Downloading update...',
  },
  autoDownload: {
    id: 'updateSection.autoDownload',
    defaultMessage:
      'Crane will download the update in the background and install it the next time you quit or restart.',
  },
  manualDownloadHint: {
    id: 'updateSection.manualDownloadHint',
    defaultMessage: 'Auto-update unavailable? Download the open-source build manually:',
  },
  manualDownloadLink: {
    id: 'updateSection.manualDownloadLink',
    defaultMessage: 'Download page',
  },
});

/**
 * Open-source release page. Purely a manual fallback when the self-hosted feed
 * fails — automatic checks/installs never use GitHub.
 */
const OPEN_SOURCE_RELEASE_URL = 'https://github.com/moponer/Crane/releases/latest';

type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'installing'
  | 'success'
  | 'error'
  | 'ready';

interface UpdateInfo {
  currentVersion: string;
  latestVersion?: string;
  isUpdateAvailable?: boolean;
  error?: string;
}

interface UpdateEventData {
  version?: string;
  percent?: number;
}

export default function UpdateSection() {
  const intl = useIntl();
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>('idle');
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo>({
    currentVersion: '',
  });
  const [progress, setProgress] = useState<number>(0);
  const [disableAutoDownload, setDisableAutoDownload] = useState<boolean>(false);
  const [autoDownloadForcedByEnv, setAutoDownloadForcedByEnv] = useState<boolean>(false);
  const progressTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastProgressRef = React.useRef<number>(0);

  useEffect(() => {
    const currentVersion = window.electron.getVersion();
    setUpdateInfo((prev) => ({ ...prev, currentVersion }));

    window.electron.getUpdateState().then((state) => {
      if (state) {
        setUpdateInfo((prev) => ({
          ...prev,
          isUpdateAvailable: state.updateAvailable,
          latestVersion: state.latestVersion,
        }));
      }
    });

    window.electron.getSetting('disableAutoDownload').then((stored) => {
      setDisableAutoDownload(!!stored);
    });
    window.electron.getAutoDownloadDisabled().then((effective) => {
      window.electron.getSetting('disableAutoDownload').then((stored) => {
        setAutoDownloadForcedByEnv(effective && !stored);
      });
    });

    window.electron.onUpdaterEvent((event) => {
      switch (event.event) {
        case 'checking-for-update':
          setUpdateStatus('checking');
          break;

        case 'update-available':
          setUpdateStatus('idle');
          setUpdateInfo((prev) => ({
            ...prev,
            latestVersion: (event.data as UpdateEventData)?.version,
            isUpdateAvailable: true,
          }));
          break;

        case 'update-not-available':
          setUpdateStatus('idle');
          setUpdateInfo((prev) => ({
            ...prev,
            isUpdateAvailable: false,
          }));
          break;

        case 'download-progress': {
          setUpdateStatus('downloading');

          const rawPercent = (event.data as UpdateEventData)?.percent;
          const newProgress = typeof rawPercent === 'number' ? Math.round(rawPercent) : 0;

          if (newProgress > lastProgressRef.current) {
            lastProgressRef.current = newProgress;

            if (progressTimeoutRef.current) {
              clearTimeout(progressTimeoutRef.current);
            }

            progressTimeoutRef.current = setTimeout(() => {
              setProgress(newProgress);
            }, 50);
          }
          break;
        }

        case 'update-downloaded':
          setUpdateStatus('ready');
          setProgress(100);
          break;

        case 'error':
          setUpdateStatus('error');
          setUpdateInfo((prev) => ({
            ...prev,
            error: String(event.data || 'An error occurred'),
          }));
          setTimeout(() => setUpdateStatus('idle'), 5000);
          break;
      }
    });

    return () => {
      if (progressTimeoutRef.current) {
        clearTimeout(progressTimeoutRef.current);
      }
    };
  }, []);

  const checkForUpdates = async () => {
    setUpdateStatus('checking');
    setProgress(0);
    lastProgressRef.current = 0;

    try {
      const result = await window.electron.checkForUpdates();

      if (result.error) {
        throw new Error(result.error);
      }

      if (!result.error && updateInfo.isUpdateAvailable === false) {
        setUpdateStatus('success');
        setTimeout(() => setUpdateStatus('idle'), 3000);
      }
    } catch (error) {
      console.error('Error checking for updates:', error);
      setUpdateInfo((prev) => ({
        ...prev,
        error: errorMessage(error, 'Failed to check for updates'),
      }));
      setUpdateStatus('error');
      setTimeout(() => setUpdateStatus('idle'), 5000);
    }
  };

  const installUpdate = async () => {
    setUpdateStatus('installing');
    try {
      const result = await window.electron.installUpdate();
      if (result.error) {
        throw new Error(result.error);
      }
    } catch (error) {
      setUpdateInfo((prev) => ({
        ...prev,
        error: errorMessage(error, 'Failed to install update'),
      }));
      setUpdateStatus('error');
      setTimeout(() => setUpdateStatus('ready'), 5000);
    }
  };

  const downloadUpdate = async () => {
    setUpdateStatus('downloading');
    setProgress(0);
    lastProgressRef.current = 0;
    try {
      const result = await window.electron.downloadUpdate();
      if (result.error) {
        throw new Error(result.error);
      }
    } catch (error) {
      setUpdateInfo((prev) => ({
        ...prev,
        error: errorMessage(error, 'Failed to download update'),
      }));
      setUpdateStatus('error');
      setTimeout(() => setUpdateStatus('idle'), 5000);
    }
  };

  const toggleAutoDownload = async (disabled: boolean) => {
    setDisableAutoDownload(disabled);
    await window.electron.setSetting('disableAutoDownload', disabled);
  };

  const getStatusIcon = () => {
    switch (updateStatus) {
      case 'checking':
      case 'downloading':
      case 'installing':
        return <Loader2 className="w-4 h-4 animate-spin" />;
      case 'success':
        return <CheckCircle className="w-4 h-4 text-text-success" />;
      case 'error':
        return <AlertCircle className="w-4 h-4 text-text-danger" />;
      case 'ready':
        return <CheckCircle className="w-4 h-4 text-text-info" />;
      default:
        return updateInfo.isUpdateAvailable ? <Download className="w-4 h-4" /> : null;
    }
  };

  const autoDownloadEffectivelyDisabled = disableAutoDownload || autoDownloadForcedByEnv;

  const statusMessage = (() => {
    switch (updateStatus) {
      case 'checking':
        return intl.formatMessage(i18n.checking);
      case 'downloading':
        return intl.formatMessage(i18n.downloadingUpdate);
      case 'ready':
      case 'installing':
        return intl.formatMessage(i18n.downloadReady);
      case 'success':
        return updateInfo.isUpdateAvailable === false
          ? intl.formatMessage(i18n.latestVersion)
          : intl.formatMessage(i18n.updateAvailable);
      case 'error':
        return updateInfo.error || 'An error occurred';
      default:
        return '';
    }
  })();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono text-2xl text-text-primary">
          {updateInfo.currentVersion || intl.formatMessage(i18n.loading)}
        </span>
        <span className="text-xs text-text-secondary">
          {intl.formatMessage(i18n.currentVersion)}
        </span>
        {updateInfo.latestVersion && updateInfo.isUpdateAvailable && (
          <span className="text-xs font-medium text-text-info">
            {intl.formatMessage(i18n.versionAvailable, { version: updateInfo.latestVersion })}
          </span>
        )}
        {updateInfo.currentVersion && updateInfo.isUpdateAvailable === false && (
          <span className="text-xs text-text-success">
            {intl.formatMessage(i18n.upToDate)}
          </span>
        )}
      </div>

      {statusMessage && (
        <div className="rounded-md border border-borderSubtle bg-background-secondary px-3 py-2.5">
          <div className="flex items-center gap-2 text-xs text-text-secondary">
            {getStatusIcon()}
            <span className="min-w-0 flex-1 truncate">{statusMessage}</span>
            {updateStatus === 'downloading' && (
              <span className="tabular-nums text-text-primary">{Math.round(progress)}%</span>
            )}
          </div>
          {updateStatus === 'downloading' && (
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-background-tertiary">
              <div
                className="h-full rounded-full bg-background-info transition-[width] duration-150 ease-out"
                style={{ width: `${Math.max(progress, 0)}%` }}
              />
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={checkForUpdates}
          disabled={updateStatus !== 'idle' && updateStatus !== 'error'}
          variant="secondary"
          size="sm"
        >
          {intl.formatMessage(i18n.checkForUpdates)}
        </Button>

        {updateInfo.isUpdateAvailable &&
          updateStatus === 'idle' &&
          autoDownloadEffectivelyDisabled && (
            <Button onClick={downloadUpdate} variant="secondary" size="sm">
              {intl.formatMessage(i18n.downloadNow)}
            </Button>
          )}

        {(updateStatus === 'ready' || updateStatus === 'installing') && (
          <Button
            onClick={installUpdate}
            disabled={updateStatus === 'installing'}
            variant="default"
            size="sm"
          >
            {intl.formatMessage(i18n.installAndRestart)}
          </Button>
        )}
      </div>

      {updateInfo.isUpdateAvailable && updateStatus === 'idle' && (
        <p className="text-xs text-text-secondary">
          {autoDownloadEffectivelyDisabled
            ? intl.formatMessage(i18n.autoDownloadDisabledNote)
            : intl.formatMessage(i18n.autoDownload)}
        </p>
      )}

      <div className="mt-4 pt-4 border-t border-borderSubtle">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="text-text-secondary">
            {intl.formatMessage(i18n.manualDownloadHint)}
          </span>
          <button
            type="button"
            className="text-text-info hover:underline"
            onClick={() => void window.electron.openExternal(OPEN_SOURCE_RELEASE_URL)}
          >
            {intl.formatMessage(i18n.manualDownloadLink)}
          </button>
        </div>
      </div>

      <div className="mt-6 pt-4 border-t border-borderSubtle">
        {autoDownloadForcedByEnv ? (
          <p className="text-xs text-text-warning">
            {intl.formatMessage(i18n.autoDownloadDisabledByEnv)}
          </p>
        ) : (
          <label className="flex items-start gap-3 cursor-pointer group">
            <input
              type="checkbox"
              className="mt-0.5 cursor-pointer accent-bgApp"
              checked={disableAutoDownload}
              onChange={(e) => toggleAutoDownload(e.target.checked)}
            />
            <div>
              <p className="text-sm text-text-primary group-hover:text-text-primary">
                {intl.formatMessage(i18n.disableAutoDownload)}
              </p>
              <p className="text-xs text-text-secondary mt-0.5">
                {intl.formatMessage(i18n.disableAutoDownloadDesc)}
              </p>
            </div>
          </label>
        )}
      </div>
    </div>
  );
}
