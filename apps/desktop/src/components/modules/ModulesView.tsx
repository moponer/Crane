// 模块页：列表 / 启停 / 安装 / 卸载。数据来自壳主进程（modules IPC，读
// hx-module 注册表目录），变更走 hx-mod CLI，桥接（hx-mcp-bridge）由引擎拉起。

import { useCallback, useEffect, useState } from 'react';
import { Boxes, Download, FolderOpen, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { FeaturePage } from '../ui/feature-page';
import { ListRow } from '../ui/list-row';
import { Badge, type BadgeTone } from '../ui/badge';
import { EmptyState, ErrorState, LoadingState } from '../ui/state';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { errorMessage } from '../../utils/conversionUtils';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  title: { id: 'modulesView.title', defaultMessage: 'Modules' },
  description: {
    id: 'modulesView.description',
    defaultMessage:
      'Enable a module to expose its tools in chats. Install new ones from a GitHub release asset, a URL, or a local zip.',
  },
  refresh: { id: 'modulesView.refresh', defaultMessage: 'Refresh' },
  install: { id: 'modulesView.install', defaultMessage: 'Install' },
  installing: { id: 'modulesView.installing', defaultMessage: 'Installing…' },
  uninstall: { id: 'modulesView.uninstall', defaultMessage: 'Uninstall' },
  running: { id: 'modulesView.running', defaultMessage: 'Running' },
  disabled: { id: 'modulesView.disabled', defaultMessage: 'Disabled' },
  crashedAutoDisabled: {
    id: 'modulesView.crashedAutoDisabled',
    defaultMessage: 'Crashed · auto-disabled',
  },
  toolsCount: {
    id: 'modulesView.toolsCount',
    defaultMessage: '{count, plural, =0 {no tools} other {# tools}}',
  },
  empty: {
    id: 'modulesView.empty',
    defaultMessage: 'No modules installed',
  },
  emptyDescription: {
    id: 'modulesView.emptyDescription',
    defaultMessage:
      'Install a module to add tools. Install sources: a GitHub release asset, a URL, or a local zip/directory.',
  },
  sourceGithub: { id: 'modulesView.sourceGithub', defaultMessage: 'GitHub (repo asset)' },
  sourceUrl: { id: 'modulesView.sourceUrl', defaultMessage: 'URL' },
  sourceZip: { id: 'modulesView.sourceZip', defaultMessage: 'Local zip' },
  sourceLocal: { id: 'modulesView.sourceLocal', defaultMessage: 'Local directory' },
  githubPlaceholder: { id: 'modulesView.githubPlaceholder', defaultMessage: 'owner/repo' },
  urlPlaceholder: {
    id: 'modulesView.urlPlaceholder',
    defaultMessage: 'https://…/module.zip',
  },
  zipPlaceholder: { id: 'modulesView.zipPlaceholder', defaultMessage: 'C:\\path\\to\\module.zip' },
  localPlaceholder: { id: 'modulesView.localPlaceholder', defaultMessage: 'C:\\path\\to\\module' },
  assetPlaceholder: {
    id: 'modulesView.assetPlaceholder',
    defaultMessage: 'Release asset, e.g. *windows*.zip',
  },
  openFolder: { id: 'modulesView.openFolder', defaultMessage: 'Open folder' },
  bridgeMissing: {
    id: 'modulesView.bridgeMissing',
    defaultMessage:
      'The module bridge is missing. Run `pnpm --dir apps/desktop run modules:build`, then restart Crane. Expected: {path}',
  },
  cliMissing: {
    id: 'modulesView.cliMissing',
    defaultMessage:
      'The module CLI is missing, so installs and toggles will fail. Run `pnpm --dir apps/desktop run modules:build` and restart Crane. Expected: {path}',
  },
  installFailed: { id: 'modulesView.installFailed', defaultMessage: 'Install failed' },
  loadFailed: { id: 'modulesView.loadFailed', defaultMessage: 'Failed to load modules' },
  tryAgain: { id: 'modulesView.tryAgain', defaultMessage: 'Try again' },
  toggleFailed: { id: 'modulesView.toggleFailed', defaultMessage: 'Failed to change module state' },
  uninstallConfirm: {
    id: 'modulesView.uninstallConfirm',
    defaultMessage: 'Uninstall module {id}?',
  },
});

interface ModuleRow {
  id: string;
  name: string;
  version: string;
  kind: string;
  description: string;
  tools: string[];
  views: string[];
  commands: string[];
  capabilities: { fs?: string[]; net?: string[]; exec?: string[] };
  autostart: boolean;
  lazy: boolean;
  enabled: boolean;
  installed: boolean;
  crashed: boolean;
  crashReason: { at?: number; reason?: string } | null;
  dir: string;
}

interface ModulesPayload {
  bridgePath: string;
  bridgeAvailable: boolean;
  modCliPath: string;
  modCliAvailable: boolean;
  modulesDir: string;
  modules: ModuleRow[];
}

export default function ModulesView() {
  const intl = useIntl();
  const [payload, setPayload] = useState<ModulesPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [installOpen, setInstallOpen] = useState(false);
  const [installSource, setInstallSource] = useState<'github' | 'url' | 'zip' | 'local'>('github');
  const [installValue, setInstallValue] = useState('');
  const [installAsset, setInstallAsset] = useState(() => {
    const platform = window.electron?.platform;
    if (platform === 'darwin') return '*macos*.zip';
    if (platform === 'linux') return '*linux*.zip';
    return '*windows*.zip';
  });
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState('');
  const [notice, setNotice] = useState('');

  const reload = useCallback(async () => {
    try {
      const data = (await window.electron.modules.list()) as unknown as ModulesPayload;
      setPayload(data);
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const toggle = async (row: ModuleRow) => {
    setBusyId(row.id);
    setNotice('');
    try {
      const result = await window.electron.modules.setEnabled(row.id, !row.enabled);
      if (!result.ok) {
        setNotice(`${intl.formatMessage(i18n.toggleFailed)}: ${result.output}`);
      }
    } catch (e) {
      setNotice(`${intl.formatMessage(i18n.toggleFailed)}: ${errorMessage(e)}`);
    } finally {
      await reload();
      setBusyId('');
    }
  };

  const uninstall = async (row: ModuleRow) => {
    if (!window.confirm(intl.formatMessage(i18n.uninstallConfirm, { id: row.id }))) {
      return;
    }
    setBusyId(row.id);
    setNotice('');
    try {
      const result = await window.electron.modules.uninstall(row.id);
      if (!result.ok) {
        setNotice(`${result.output}`);
      }
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      await reload();
      setBusyId('');
    }
  };

  const install = async () => {
    if (!installValue.trim()) return;
    setInstalling(true);
    setInstallError('');
    try {
      const result = await window.electron.modules.install({
        source: installSource,
        value: installValue.trim(),
        asset: installSource === 'github' ? installAsset.trim() || undefined : undefined,
      });
      if (result.ok) {
        setInstallValue('');
        setInstallOpen(false);
        setNotice(result.output);
        await reload();
      } else {
        setInstallError(`${intl.formatMessage(i18n.installFailed)}: ${result.output}`);
      }
    } catch (e) {
      setInstallError(`${intl.formatMessage(i18n.installFailed)}: ${errorMessage(e)}`);
    } finally {
      setInstalling(false);
    }
  };

  const statusBadge = (row: ModuleRow) => {
    const status: BadgeTone =
      row.crashed && !row.enabled ? 'danger' : row.enabled ? 'success' : 'neutral';
    const label =
      row.crashed && !row.enabled
        ? intl.formatMessage(i18n.crashedAutoDisabled)
        : row.enabled
          ? intl.formatMessage(i18n.running)
          : intl.formatMessage(i18n.disabled);
    return (
      <Badge tone={status} dot>
        {label}
      </Badge>
    );
  };

  const modules = payload?.modules ?? [];

  const renderContent = () => {
    if (loading) {
      return <LoadingState rows={3} label={intl.formatMessage(i18n.title)} />;
    }

    if (error && !payload) {
      return (
        <ErrorState
          message={error}
          onRetry={() => void reload()}
          retryLabel={intl.formatMessage(i18n.tryAgain)}
        />
      );
    }

    if (modules.length === 0) {
      return (
        <EmptyState
          icon={<Boxes className="size-5" />}
          title={intl.formatMessage(i18n.empty)}
          description={intl.formatMessage(i18n.emptyDescription)}
        />
      );
    }

    return (
      <div className="flex flex-col gap-0.5">
        {modules.map((row) => (
          <ListRow
            key={row.id}
            icon={<Boxes className="size-4" />}
            title={row.name}
            badges={
              <>
                <Badge tone="neutral">{row.kind}</Badge>
                {statusBadge(row)}
              </>
            }
            subtitle={[
              row.description,
              row.id,
              `v${row.version}`,
              intl.formatMessage(i18n.toolsCount, { count: row.tools?.length ?? 0 }),
              row.tools?.length ? row.tools.slice(0, 5).join(', ') : '',
              row.crashed && row.crashReason?.reason ? row.crashReason.reason : '',
            ]
              .filter(Boolean)
              .join(' · ')}
            showActions="always"
            actions={
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void uninstall(row)}
                  disabled={busyId === row.id}
                  aria-label={`${intl.formatMessage(i18n.uninstall)} ${row.id}`}
                >
                  {busyId === row.id ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Trash2 className="size-4" />
                  )}
                </Button>
                <Switch
                  checked={row.enabled}
                  disabled={busyId === row.id}
                  onCheckedChange={() => void toggle(row)}
                  aria-label={`${row.name}`}
                />
              </>
            }
          />
        ))}
      </div>
    );
  };

  return (
    <FeaturePage
      title={intl.formatMessage(i18n.title)}
      description={intl.formatMessage(i18n.description)}
      width="content"
      actions={
        <>
          <Button
            variant="outline"
            onClick={() => void reload()}
            aria-label={intl.formatMessage(i18n.refresh)}
          >
            <RefreshCw className="size-4" />
          </Button>
          <Button
            variant="outline"
            onClick={() => void window.electron.modules.openFolder()}
            aria-label={intl.formatMessage(i18n.openFolder)}
          >
            <FolderOpen className="size-4" />
          </Button>
          <Button onClick={() => setInstallOpen((v) => !v)}>
            <Download className="size-4" />
            {intl.formatMessage(i18n.install)}
          </Button>
        </>
      }
    >
      {payload && !payload.bridgeAvailable ? (
        <div className="mb-3 rounded-md border border-border-warning/40 bg-background-warning/10 px-3 py-2 text-xs text-text-warning">
          {intl.formatMessage(i18n.bridgeMissing, { path: payload.bridgePath })}
        </div>
      ) : null}
      {payload && !payload.modCliAvailable ? (
        <div className="mb-3 rounded-md border border-border-warning/40 bg-background-warning/10 px-3 py-2 text-xs text-text-warning">
          {intl.formatMessage(i18n.cliMissing, { path: payload.modCliPath })}
        </div>
      ) : null}
      {notice ? (
        <div className="mb-3 rounded-md bg-background-tertiary px-3 py-2 text-xs text-text-secondary">
          {notice}
        </div>
      ) : null}
      {error && payload ? <ErrorState inline message={error} className="mb-3" /> : null}

      {installOpen ? (
        <div className="mb-4 flex flex-col gap-2 rounded-lg bg-background-tertiary p-3">
          <div className="flex flex-wrap gap-1.5">
            {(['github', 'url', 'zip', 'local'] as const).map((source) => (
              <button
                key={source}
                onClick={() => setInstallSource(source)}
                className={`rounded-md border px-2.5 py-1 text-xs ${
                  installSource === source
                    ? 'border-border-info bg-background-info/10 text-text-info'
                    : 'border-border-primary text-text-secondary hover:bg-background-secondary'
                }`}
              >
                {intl.formatMessage(
                  source === 'github'
                    ? i18n.sourceGithub
                    : source === 'url'
                      ? i18n.sourceUrl
                      : source === 'zip'
                        ? i18n.sourceZip
                        : i18n.sourceLocal
                )}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <Input
              value={installValue}
              onChange={(e) => setInstallValue(e.target.value)}
              placeholder={intl.formatMessage(
                installSource === 'github'
                  ? i18n.githubPlaceholder
                  : installSource === 'url'
                    ? i18n.urlPlaceholder
                    : installSource === 'zip'
                      ? i18n.zipPlaceholder
                      : i18n.localPlaceholder
              )}
              aria-label={intl.formatMessage(i18n.install)}
            />
            <Button onClick={() => void install()} disabled={installing || !installValue.trim()}>
              {installing ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                intl.formatMessage(i18n.install)
              )}
            </Button>
          </div>
          {installSource === 'github' ? (
            <Input
              value={installAsset}
              onChange={(e) => setInstallAsset(e.target.value)}
              placeholder={intl.formatMessage(i18n.assetPlaceholder)}
              aria-label={intl.formatMessage(i18n.assetPlaceholder)}
            />
          ) : null}
          {installError ? <ErrorState inline message={installError} /> : null}
        </div>
      ) : null}

      {renderContent()}
    </FeaturePage>
  );
}
