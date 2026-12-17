import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Download, MonitorDown, LayoutGrid, Play, Trash2, Upload } from 'lucide-react';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { FeaturePage } from '../ui/feature-page';
import { CardGrid } from '../ui/list-row';
import { EmptyState, ErrorState, LoadingState } from '../ui/state';
import type { GooseApp } from '../../types/apps';
import { deleteMcpApp, exportMcpApp, importMcpApp, listMcpApps } from '../../acp/mcp-apps';
import { useChatContext } from '../../contexts/ChatContext';
import { formatAppName } from '../../utils/conversionUtils';
import { errorMessage } from '../../utils/conversionUtils';
import { isRetiredGooseChatApp } from '../../utils/retiredApps';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  errorLoading: {
    id: 'appsView.errorLoading',
    defaultMessage: 'Error loading apps: {error}',
  },
  retry: {
    id: 'appsView.retry',
    defaultMessage: 'Retry',
  },
  title: {
    id: 'appsView.title',
    defaultMessage: 'Apps',
  },
  importApp: {
    id: 'appsView.importApp',
    defaultMessage: 'Import App',
  },
  missingTitleBar: {
    id: 'appsView.missingTitleBar',
    defaultMessage:
      'This app has no title bar. Apps must render their own title bar (an element with data-crane-titlebar) before they can be imported.',
  },
  description: {
    id: 'appsView.description',
    defaultMessage:
      'Panels provided by your MCP servers — including setup screens that installed extensions ship with — and apps built by Crane itself. Ask Crane in chat to build a new app and it will appear here.',
  },
  loading: {
    id: 'appsView.loading',
    defaultMessage: 'Loading apps...',
  },
  noAppsTitle: {
    id: 'appsView.noAppsTitle',
    defaultMessage: 'No apps available',
  },
  noAppsDescription: {
    id: 'appsView.noAppsDescription',
    defaultMessage:
      'Open a chat and ask Crane for the app you want to have. It can build one for you and that will appear here. Or if somebody shared an app, you can import it using the button above.',
  },
  customApp: {
    id: 'appsView.customApp',
    defaultMessage: 'Custom app',
  },
  launch: {
    id: 'appsView.launch',
    defaultMessage: 'Launch',
  },
  downloadApp: {
    id: 'appsView.downloadApp',
    defaultMessage: 'Download app',
  },
  exportAppExe: {
    id: 'appsView.exportAppExe',
    defaultMessage: 'Export as standalone app (.exe)',
  },
  retiredChatApp: {
    id: 'appsView.retiredChatApp',
    defaultMessage: 'Chat app retired',
  },
  retiredChatAppDetail: {
    id: 'appsView.retiredChatAppDetail',
    defaultMessage: 'We removed this feature because MCP sampling is no longer supported.',
  },
  deleteConfirm: {
    id: 'appsView.deleteConfirm',
    defaultMessage: 'Delete "{name}"? This cannot be undone.',
  },
  deleteApp: {
    id: 'appsView.deleteApp',
    defaultMessage: 'Delete app',
  },
  errorPrefix: {
    id: 'appsView.errorPrefix',
    defaultMessage: 'Error: {error}',
  },
});

const CRANE_APPS_EXTENSION = 'apps';

/** Crane 用 apps 扩展自己生成的应用（可导出/导入/删除）。 */
function isCraneBuiltApp(app: GooseApp): boolean {
  return app.mcpServers?.includes(CRANE_APPS_EXTENSION) ?? false;
}

/**
 * 「应用」页收录所有带 ui:// 面板的扩展：
 * 既有 Crane 自己生成的应用，也有从市场装进来、自带设置界面的扩展（如 crane-notify）。
 * Crane 生成的应用排前面，其余按名称排序，保证列表顺序稳定。
 */
function toPanelApps(list: GooseApp[]): GooseApp[] {
  return [...list].sort((a, b) => {
    const rank = Number(isCraneBuiltApp(b)) - Number(isCraneBuiltApp(a));
    if (rank !== 0) return rank;
    return formatAppName(a.name).localeCompare(formatAppName(b.name));
  });
}

export default function AppsView() {  const intl = useIntl();
  const [apps, setApps] = useState<GooseApp[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [deletesInProgress, setDeletesInProgress] = useState<Set<string>>(new Set());
  const [exportsInProgress, setExportsInProgress] = useState<Set<string>>(new Set());
  const chatContext = useChatContext();
  const sessionId = chatContext?.chat.sessionId;

  // Load cached apps immediately on mount
  useEffect(() => {
    const loadCachedApps = async () => {
      try {
        const cachedApps = await listMcpApps();
        setApps(toPanelApps(cachedApps));
      } catch (err) {
        console.warn('Failed to load cached apps:', err);
      } finally {
        setLoading(false);
      }
    };

    loadCachedApps();
  }, []);

  const refreshAppsExtensionList = useCallback(async (activeSessionId?: string) => {
    const cacheApps = toPanelApps(await listMcpApps());

    if (!activeSessionId) {
      setApps(cacheApps);
      return;
    }

    try {
      const sessionApps = toPanelApps(await listMcpApps(activeSessionId));
      const merged = new Map<string, GooseApp>();
      for (const app of cacheApps) {
        merged.set(app.uri, app);
      }
      for (const app of sessionApps) {
        merged.set(app.uri, app);
      }
      setApps(Array.from(merged.values()));
      setError(null);
    } catch (err) {
      console.warn('Failed to refresh apps from session:', err);
      setApps(cacheApps);
      if (cacheApps.length === 0) {
        setError(errorMessage(err, 'Failed to load apps'));
      }
    }
  }, []);

  useEffect(() => {
    if (!sessionId) return;

    refreshAppsExtensionList(sessionId);
  }, [sessionId, refreshAppsExtensionList]);

  useEffect(() => {
    const handlePlatformEvent = (event: Event) => {
      const customEvent = event as CustomEvent;
      const eventData = customEvent.detail;

      if (eventData?.extension === 'apps') {
        const eventSessionId = eventData.sessionId || sessionId;
        refreshAppsExtensionList(eventSessionId).catch((err) => {
          console.warn('Failed to refresh apps after platform event:', err);
        });
      }
    };

    window.addEventListener('platform-event', handlePlatformEvent);
    return () => window.removeEventListener('platform-event', handlePlatformEvent);
  }, [sessionId, refreshAppsExtensionList]);

  const loadApps = useCallback(async () => {
    if (!sessionId) return;

    try {
      setLoading(true);
      await refreshAppsExtensionList(sessionId);
    } finally {
      setLoading(false);
    }
  }, [sessionId, refreshAppsExtensionList]);

  const handleLaunchApp = async (app: GooseApp) => {
    try {
      await window.electron.launchApp(app);
    } catch (err) {
      console.error('Failed to launch app:', err);
      // App launch errors shouldn't hide the apps list, just log it
    }
  };

  const handleDeleteApp = async (app: GooseApp) => {
    if (
      !window.confirm(intl.formatMessage(i18n.deleteConfirm, { name: formatAppName(app.name) }))
    ) {
      return;
    }

    setDeletesInProgress((prev) => new Set(prev).add(app.name));
    setError(null);

    try {
      await deleteMcpApp(app.name);
      await window.electron.closeApp(app.name).catch(() => undefined);
      setApps((prev) => prev.filter((a) => a.name !== app.name));
    } catch (err) {
      console.error('Failed to delete app:', err);
      setError(errorMessage(err, 'Failed to delete app'));
    } finally {
      setDeletesInProgress((prev) => {
        const next = new Set(prev);
        next.delete(app.name);
        return next;
      });
    }
  };

  const handleDownloadApp = async (app: GooseApp) => {
    try {
      const html = await exportMcpApp(app.name);
      const blob = new Blob([html], { type: 'text/html' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${app.name}.html`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Failed to export app:', err);
      setError(errorMessage(err, 'Failed to export app'));
    }
  };

  const handleExportAppExe = async (app: GooseApp) => {
    const exportKey = app.name;
    if (exportsInProgress.has(exportKey)) return;
    setExportsInProgress((prev) => new Set(prev).add(exportKey));
    setError(null);
    try {
      const html = await exportMcpApp(app.name);
      const result = await window.electron.exportAppExe({ name: app.name, html });
      if (result?.error) {
        throw new Error(result.error);
      }
    } catch (err) {
      console.error('Failed to export standalone app:', err);
      setError(errorMessage(err, 'Failed to export app'));
    } finally {
      setExportsInProgress((prev) => {
        const next = new Set(prev);
        next.delete(exportKey);
        return next;
      });
    }
  };

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleUploadApp = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      const text = await file.text();
      // 强制应用自带标题栏：导入的应用 UI 必须含 data-crane-titlebar，否则拒绝。
      if (!/data-crane-titlebar/.test(text)) {
        setError(intl.formatMessage(i18n.missingTitleBar));
        event.target.value = '';
        return;
      }
      await importMcpApp(text);

      const cachedApps = await listMcpApps();
      setApps(toPanelApps(cachedApps));
      setError(null);
    } catch (err) {
      console.error('Failed to import app:', err);
      setError(errorMessage(err, 'Failed to import app'));
    }
    event.target.value = '';
  };

  const importButton = (
    <Button variant="outline" size="sm" onClick={handleImportClick}>
      <Upload className="size-4" />
      {intl.formatMessage(i18n.importApp)}
    </Button>
  );

  const renderContent = () => {
    if (loading) {
      return <LoadingState variant="grid" rows={6} label={intl.formatMessage(i18n.loading)} />;
    }

    // Only show error-only state if we have no apps to display
    if (error && apps.length === 0) {
      return (
        <ErrorState
          message={intl.formatMessage(i18n.errorLoading, { error })}
          onRetry={loadApps}
          retryLabel={intl.formatMessage(i18n.retry)}
        />
      );
    }

    if (apps.length === 0) {
      return (
        <EmptyState
          icon={<LayoutGrid className="size-5" />}
          title={intl.formatMessage(i18n.noAppsTitle)}
          description={intl.formatMessage(i18n.noAppsDescription)}
          action={importButton}
        />
      );
    }

    return (
      <CardGrid>
        {apps.map((app) => {
          const isCustomApp = isCraneBuiltApp(app);
          const retiredChatApp = isRetiredGooseChatApp(app);
          const canDelete = isCustomApp && app.deletable === true;
          const deleteInProgress = deletesInProgress.has(app.name);
          return (
            <Card
              key={`${app.uri}-${app.mcpServers?.join(',')}`}
              className="gap-3 p-4 transition-colors hover:bg-background-secondary"
            >
              {retiredChatApp && (
                <div className="flex items-start gap-2 rounded-md border border-border-warning bg-background-warning/10 px-3 py-2 text-text-warning">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <div>
                    <p className="text-sm font-medium">{intl.formatMessage(i18n.retiredChatApp)}</p>
                    <p className="mt-1 text-xs leading-5">
                      {intl.formatMessage(i18n.retiredChatAppDetail)}
                    </p>
                  </div>
                </div>
              )}

              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="min-w-0 truncate text-sm font-medium text-text-primary">
                    {formatAppName(app.name)}
                  </h3>
                  {app.mcpServers && app.mcpServers.length > 0 && (
                    <Badge tone="neutral" className="max-w-[45%]">
                      <span className="min-w-0 truncate">
                        {isCustomApp
                          ? intl.formatMessage(i18n.customApp)
                          : app.mcpServers.join(', ')}
                      </span>
                    </Badge>
                  )}
                </div>
                {app.description && (
                  <p className="mt-1 line-clamp-3 text-xs leading-5 text-text-secondary">
                    {app.description}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2">
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => handleLaunchApp(app)}
                  disabled={retiredChatApp}
                  className="flex-1"
                >
                  <Play className="size-4" />
                  {intl.formatMessage(i18n.launch)}
                </Button>
                {isCustomApp && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleDownloadApp(app)}
                    className="size-8 p-0"
                    aria-label={intl.formatMessage(i18n.downloadApp)}
                    title={intl.formatMessage(i18n.downloadApp)}
                  >
                    <Download className="size-4" />
                  </Button>
                )}
                {isCustomApp && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleExportAppExe(app)}
                    disabled={exportsInProgress.has(app.name)}
                    className="size-8 p-0"
                    aria-label={intl.formatMessage(i18n.exportAppExe)}
                    title={intl.formatMessage(i18n.exportAppExe)}
                  >
                    <MonitorDown className="size-4" />
                  </Button>
                )}
                {canDelete && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleDeleteApp(app)}
                    disabled={deleteInProgress}
                    className="size-8 p-0 text-text-danger hover:text-text-danger"
                    aria-label={intl.formatMessage(i18n.deleteApp)}
                    title={intl.formatMessage(i18n.deleteApp)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </div>
            </Card>
          );
        })}
      </CardGrid>
    );
  };

  return (
    <FeaturePage
      title={intl.formatMessage(i18n.title)}
      description={intl.formatMessage(i18n.description)}
      actions={importButton}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".html"
        onChange={handleUploadApp}
        className="hidden"
      />

      {error && apps.length > 0 && (
        <div className="mb-3">
          <ErrorState inline message={intl.formatMessage(i18n.errorPrefix, { error })} />
        </div>
      )}

      {renderContent()}
    </FeaturePage>
  );
}
