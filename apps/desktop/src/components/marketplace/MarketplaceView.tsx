// 云端扩展市场：从 Crane 云端拉取索引渲染目录，一键把条目装成本地 MCP 扩展。
// 云端 API 是唯一事实源；本机已装版本被下架时自动禁用并提示。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, ExternalLink, RefreshCw, Upload } from 'lucide-react';
import { FeaturePage } from '../ui/feature-page';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { BaseModal } from '../ui/BaseModal';
import { Input } from '../ui/input';
import { useConfig, type FixedExtensionEntry } from '../ConfigContext';
import { toastService } from '../../toasts';
import { matchRevoked } from '../../marketplaceSync';
import { defineMessages, useIntl } from '../../i18n';
import type {
  MarketplaceExtension,
  MarketplaceIndex,
  MarketplaceIndexEntry,
  MarketplaceRevokedVersion,
} from '../../types/marketplace';
import SubmitModal from './SubmitModal';

const EXTENSION_DIR_PLACEHOLDER = '${EXTENSION_DIR}';

const i18n = defineMessages({
  title: { id: 'marketplaceView.title', defaultMessage: 'Marketplace' },
  description: {
    id: 'marketplaceView.description',
    defaultMessage: 'Install extensions published to the Crane marketplace.',
  },
  refresh: { id: 'marketplaceView.refresh', defaultMessage: 'Refresh' },
  loading: { id: 'marketplaceView.loading', defaultMessage: 'Loading marketplace…' },
  loadFailed: { id: 'marketplaceView.loadFailed', defaultMessage: 'Failed to load marketplace' },
  retry: { id: 'marketplaceView.retry', defaultMessage: 'Retry' },
  empty: { id: 'marketplaceView.empty', defaultMessage: 'No extensions published yet.' },
  install: { id: 'marketplaceView.install', defaultMessage: 'Install' },
  installTitle: { id: 'marketplaceView.installTitle', defaultMessage: 'Install {name}' },
  extensionDirLabel: {
    id: 'marketplaceView.extensionDirLabel',
    defaultMessage: 'Extension directory',
  },
  extensionDirHint: {
    id: 'marketplaceView.extensionDirHint',
    defaultMessage:
      'Absolute path to the downloaded extension folder. It replaces the EXTENSION_DIR placeholder in the launch command.',
  },
  installLocation: {
    id: 'marketplaceView.installLocation',
    defaultMessage: 'Install location',
  },
  installAutoNote: {
    id: 'marketplaceView.installAutoNote',
    defaultMessage:
      'Crane downloads the extension source and installs its dependencies automatically. No manual steps needed.',
  },
  commandPreview: { id: 'marketplaceView.commandPreview', defaultMessage: 'Command' },
  installSteps: { id: 'marketplaceView.installSteps', defaultMessage: 'Before installing' },
  cancel: { id: 'marketplaceView.cancel', defaultMessage: 'Cancel' },
  confirmInstall: { id: 'marketplaceView.confirmInstall', defaultMessage: 'Install' },
  installing: { id: 'marketplaceView.installing', defaultMessage: 'Installing…' },
  installed: { id: 'marketplaceView.installed', defaultMessage: 'Extension installed' },
  installedMsg: {
    id: 'marketplaceView.installedMsg',
    defaultMessage: '{name} has been added. Start a new chat to use it.',
  },
  installFailed: { id: 'marketplaceView.installFailed', defaultMessage: 'Install failed' },
  alreadyInstalled: {
    id: 'marketplaceView.alreadyInstalled',
    defaultMessage: 'Installed',
  },
  update: { id: 'marketplaceView.update', defaultMessage: 'Update' },
  installedVersion: {
    id: 'marketplaceView.installedVersion',
    defaultMessage: 'Installed {version}',
  },
  platformUnsupported: {
    id: 'marketplaceView.platformUnsupported',
    defaultMessage: 'Not for this platform',
  },
  openReadme: { id: 'marketplaceView.openReadme', defaultMessage: 'README' },
  openRepository: { id: 'marketplaceView.openRepository', defaultMessage: 'Repository' },
  official: { id: 'marketplaceView.official', defaultMessage: 'Official' },
  hasPanel: { id: 'marketplaceView.hasPanel', defaultMessage: 'Settings panel' },
  panelHint: {
    id: 'marketplaceView.panelHint',
    defaultMessage:
      'After installing, open "{panel}" in More → Apps to finish the setup — no config file editing needed.',
  },
  submit: { id: 'marketplaceView.submit', defaultMessage: 'Submit' },
  submitTitle: { id: 'marketplaceView.submitTitle', defaultMessage: 'Submit an extension' },
  revoked: { id: 'marketplaceView.revoked', defaultMessage: 'Taken down' },
  staleCache: {
    id: 'marketplaceView.staleCache',
    defaultMessage: 'Showing the last cached catalog — the cloud is unreachable.',
  },
});

function resolveEntryUrl(baseUrl: string, entry: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/api/v1/marketplace/${entry.replace(/^\/+/, '')}`;
}

function replaceAll(input: string, needle: string, replacement: string): string {
  return input.split(needle).join(replacement);
}

/**
 * 从已配置扩展的启动命令里还原市场安装版本：一键安装的目录形如
 * <root>/<id>@<version>，扩展名与市场条目的 name 一致。
 * 装了但命令里没有版本（手工 clone 的旧扩展）时值为 null，仍按已安装处理。
 */
function readInstalledVersions(list: FixedExtensionEntry[]): Map<string, string | null> {
  const versions = new Map<string, string | null>();
  for (const extension of list) {
    const command =
      extension.type === 'stdio'
        ? [extension.cmd, ...(extension.args ?? [])]
        : extension.type === 'streamable_http'
          ? [extension.uri]
          : [];
    const pattern = new RegExp(
      `${extension.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}@([0-9][0-9A-Za-z.-]*)`
    );
    versions.set(extension.name, null);
    for (const part of command) {
      const match = pattern.exec(part);
      if (match) {
        versions.set(extension.name, match[1]);
        break;
      }
    }
  }
  return versions;
}

/**
 * 市场文档统一从主进程取（域名白名单 + 代理/直连双通道），
 * 没有 preload 通道时（例如单元测试或旧构建）回退到渲染层 fetch。
 */
async function fetchMarketplaceJson<T>(url: string): Promise<T> {
  const bridge = window.electron?.marketplaceFetch;
  if (bridge) {
    const result = await bridge(url);
    if (!result.ok) {
      throw new Error(result.error ?? `HTTP ${result.status}`);
    }
    return JSON.parse(result.body ?? 'null') as T;
  }
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

function currentPlatform(): string {
  return /Windows/i.test(navigator.userAgent) ? 'windows' : /Mac/i.test(navigator.userAgent) ? 'darwin' : 'linux';
}

// 条目详情按 URL 缓存：索引刷新只在 revision 变化或手动刷新时绕过缓存。
const marketplaceDetailCache = new Map<string, MarketplaceExtension>();

/** 模块级缓存会跨测试用例残留；测试在每个用例前重置。 */
export function resetMarketplaceDetailCacheForTests() {
  marketplaceDetailCache.clear();
}

export default function MarketplaceView() {
  const intl = useIntl();
  const { addExtension, extensionsList, setExtensionEnabled } = useConfig();
  const [indexData, setIndexData] = useState<MarketplaceIndex | null>(null);
  const [details, setDetails] = useState<Record<string, MarketplaceExtension>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [installTarget, setInstallTarget] = useState<MarketplaceExtension | null>(null);
  const [stale, setStale] = useState(false);
  const [revoked, setRevoked] = useState<MarketplaceRevokedVersion[]>([]);
  const [submitOpen, setSubmitOpen] = useState(false);
  /** 旧条目（没有 files 清单）才需要手填目录；一键安装条目留空。 */
  const [extensionDir, setExtensionDir] = useState('');
  const [installRoot, setInstallRoot] = useState('');
  const [installing, setInstalling] = useState(false);

  const installedVersions = useMemo(
    () => readInstalledVersions(extensionsList),
    [extensionsList]
  );
  const platform = currentPlatform();

  const load = useCallback(async (options: { bypassCache?: boolean } = {}) => {
    setLoading(true);
    setError(null);
    try {
      const bridge = window.electron?.marketplaceIndex;
      if (!bridge) {
        throw new Error('marketplace index bridge is unavailable');
      }
      const snapshot = await bridge();
      if (!snapshot.baseUrl) {
        throw new Error('MARKETPLACE_NOT_CONFIGURED');
      }
      setStale(snapshot.stale);
      setRevoked(snapshot.revoked ?? []);
      if (!snapshot.index) {
        throw new Error('marketplace index is empty');
      }
      setIndexData(snapshot.index);

      // 每个条目一次详情请求；会话内缓存避免每次刷新都 N+1 全量重拉。
      const entries = await Promise.all(
        snapshot.index.extensions.map(async (item: MarketplaceIndexEntry) => {
          const url = resolveEntryUrl(snapshot.baseUrl, item.entry);
          const cached = options.bypassCache ? undefined : marketplaceDetailCache.get(url);
          if (cached) {
            return cached;
          }
          try {
            const detail = await fetchMarketplaceJson<MarketplaceExtension>(url);
            if (detail?.id) {
              marketplaceDetailCache.set(url, detail);
            }
            return detail;
          } catch {
            return null;
          }
        })
      );
      const map: Record<string, MarketplaceExtension> = {};
      for (const detail of entries) {
        if (detail?.id) map[detail.id] = detail;
      }
      setDetails(map);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 云端 revision 变化（后台定时同步或手动刷新）时自动重拉索引。
  useEffect(() => {
    const off = window.electron?.onMarketplaceUpdated?.(() => void load({ bypassCache: true }));
    return () => off?.();
  }, [load]);

  // 本机已装版本命中下架清单 → 立即禁用（含手工安装无法反解版本的条目）。
  const revokedMatches = useMemo(
    () =>
      matchRevoked(
        [...installedVersions.entries()].map(([name, version]) => ({ name, version })),
        revoked
      ),
    [installedVersions, revoked]
  );
  useEffect(() => {
    if (revokedMatches.length === 0) return;
    const revokedNames = new Set(revokedMatches.map((entry) => entry.id));
    for (const extension of extensionsList) {
      if (extension.enabled && revokedNames.has(extension.name)) {
        void Promise.resolve(setExtensionEnabled(extension.configKey ?? extension.name, false)).catch(
          () => undefined
        );
      }
    }
  }, [revokedMatches, extensionsList, setExtensionEnabled]);

  // 安装根目录用于在弹窗里提前告诉用户装到哪，取不到就退回相对路径展示。
  useEffect(() => {
    const bridge = window.electron?.marketplaceInstallDir;
    if (!bridge) return;
    void bridge()
      .then((dir) => setInstallRoot(typeof dir === 'string' ? dir : ''))
      .catch(() => undefined);
  }, []);

  const installFiles = installTarget?.install.files ?? [];
  const oneClick = installFiles.length > 0;
  const plannedDir =
    installTarget && installRoot
      ? `${installRoot.replace(/[\\/]+$/, '')}/${installTarget.id}@${installTarget.version}`
      : '';

  const needsExtensionDir = (ext: MarketplaceExtension): boolean =>
    (ext.install.args_template ?? []).some((arg) => arg.includes(EXTENSION_DIR_PLACEHOLDER));

  const resolvedArgs = useMemo(() => {
    if (!installTarget) return [];
    // 一键安装预览最终命令；旧条目用用户手填的目录，空则保留占位符。
    const dir = oneClick ? plannedDir : extensionDir.trim();
    return (installTarget.install.args_template ?? []).map((arg) =>
      dir ? replaceAll(arg, EXTENSION_DIR_PLACEHOLDER, dir) : arg
    );
  }, [installTarget, extensionDir, oneClick, plannedDir]);

  const openInstall = (ext: MarketplaceExtension) => {
    setInstallTarget(ext);
    setExtensionDir('');
  };

  const closeInstall = () => {
    if (installing) return;
    setInstallTarget(null);
    setExtensionDir('');
  };

  const handleInstall = async () => {
    if (!installTarget) return;
    setInstalling(true);
    try {
      let dir = extensionDir.trim();
      if (oneClick) {
        const api = window.electron?.marketplaceInstall;
        if (!api) {
          throw new Error('marketplace install bridge is unavailable');
        }
        const result = await api({
          id: installTarget.id,
          version: installTarget.version,
          files: installFiles,
          installDeps: installTarget.install.install_deps === true,
          ...(installTarget.install.install_deps_timeout
            ? { installDepsTimeoutMs: installTarget.install.install_deps_timeout * 1000 }
            : {}),
        });
        dir = result.dir;
      }

      const args = (installTarget.install.args_template ?? []).map((arg) =>
        replaceAll(arg, EXTENSION_DIR_PLACEHOLDER, dir)
      );

      await addExtension(
        installTarget.name,
        {
          name: installTarget.name,
          type: 'stdio',
          cmd: installTarget.install.cmd ?? 'node',
          args,
          description: installTarget.description,
          timeout: installTarget.install.timeout ?? 60,
          ...(installTarget.install.note
            ? { installation_notes: installTarget.install.note }
            : {}),
        },
        true
      );
      toastService.success({
        title: intl.formatMessage(i18n.installed),
        msg: intl.formatMessage(i18n.installedMsg, { name: installTarget.name }),
      });
      setInstallTarget(null);
      setExtensionDir('');

      // 自带 MCP Apps 面板的条目，装完直接把设置面板开出来。
      // 面板 HTML 由渲染层按 resourceUri 现场读取，不依赖「应用」页的缓存。
      const panel = installTarget.ui?.resources?.[0];
      if (panel && window.electron?.launchApp) {
        await window.electron
          .launchApp({
            uri: panel.uri,
            name: panel.title || installTarget.name,
            mimeType: 'text/html;profile=mcp-app',
            mcpServers: [installTarget.name],
            width: panel.width ?? 760,
            height: panel.height ?? 680,
            resizable: true,
            deletable: false,
          })
          .catch((err: unknown) => {
            console.warn('Failed to open extension settings panel:', err);
          });
      }
    } catch (err) {
      toastService.handleError(
        intl.formatMessage(i18n.installFailed),
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      setInstalling(false);
    }
  };

  const canConfirm =
    !!installTarget &&
    !installing &&
    (oneClick || !needsExtensionDir(installTarget) || extensionDir.trim().length > 0);

  const items = indexData?.extensions ?? [];

  return (
    <FeaturePage
      title={intl.formatMessage(i18n.title)}
      description={intl.formatMessage(i18n.description)}
      actions={
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => setSubmitOpen(true)}>
            <Upload className="size-4" />
            {intl.formatMessage(i18n.submit)}
          </Button>
          <Button variant="outline" onClick={() => void load({ bypassCache: true })} disabled={loading}>
            <RefreshCw className={loading ? 'size-4 animate-spin' : 'size-4'} />
            {intl.formatMessage(i18n.refresh)}
          </Button>
        </div>
      }
    >
      {loading ? (
        <p className="text-sm text-text-secondary">{intl.formatMessage(i18n.loading)}</p>
      ) : error ? (
        <Card className="border-border-danger/40">
          <CardHeader>
            <CardTitle className="text-sm font-medium text-text-danger">
              {intl.formatMessage(i18n.loadFailed)}
            </CardTitle>
            <CardDescription className="font-mono text-xs">{error}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" onClick={() => void load()}>
              {intl.formatMessage(i18n.retry)}
            </Button>
          </CardContent>
        </Card>
      ) : stale ? (
        <p className="mb-3 rounded-md border border-border-primary bg-background-info/10 px-3 py-2 text-xs leading-5 text-text-secondary">
          {intl.formatMessage(i18n.staleCache)}
        </p>
      ) : items.length === 0 ? (
        <p className="text-sm text-text-secondary">{intl.formatMessage(i18n.empty)}</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {items.map((item) => {
            const detail = details[item.id];
            const isRevokedVersion =
              revoked.some((entry) => entry.id === item.name && entry.version === item.version) ||
              revokedMatches.some((entry) => entry.id === item.name);
            const installed = installedVersions.has(item.name);
            const installedVersion = installedVersions.get(item.name) ?? undefined;
            const upToDate = installed && (!installedVersion || installedVersion === item.version);
            const unsupported =
              !!detail?.platforms?.length && !detail.platforms.includes(platform);
            return (
              <Card key={item.id} className="h-full gap-3">
                <CardHeader className="px-4">
                  <CardTitle className="flex min-w-0 flex-col gap-1.5 text-sm font-semibold text-text-primary">
                    <span className="line-clamp-2 leading-snug" title={item.title || item.name}>
                      {item.title || item.name}
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="neutral">v{item.version}</Badge>
                      {item.author === 'Crane Official' ? (
                        <Badge tone="info">{intl.formatMessage(i18n.official)}</Badge>
                      ) : null}
                      {isRevokedVersion ? (
                        <Badge tone="danger">{intl.formatMessage(i18n.revoked)}</Badge>
                      ) : null}
                      {Boolean(detail?.ui?.resources?.length) || item.has_ui === true ? (
                        <Badge tone="info">{intl.formatMessage(i18n.hasPanel)}</Badge>
                      ) : null}
                      {upToDate ? (
                        <Badge tone="success">{intl.formatMessage(i18n.alreadyInstalled)}</Badge>
                      ) : installedVersion ? (
                        <Badge tone="info">
                          {intl.formatMessage(i18n.installedVersion, {
                            version: installedVersion,
                          })}
                        </Badge>
                      ) : null}
                    </span>
                  </CardTitle>
                  <CardDescription className="line-clamp-3 leading-6">
                    {item.description}
                  </CardDescription>
                  <CardAction>
                    <Button
                      variant="default"
                      className="whitespace-nowrap"
                      disabled={upToDate || unsupported || !detail || isRevokedVersion}
                      onClick={() => detail && openInstall(detail)}
                    >
                      <Download className="size-4" />
                      {isRevokedVersion
                        ? intl.formatMessage(i18n.revoked)
                        : unsupported
                          ? intl.formatMessage(i18n.platformUnsupported)
                          : upToDate
                            ? intl.formatMessage(i18n.alreadyInstalled)
                            : installedVersion
                              ? intl.formatMessage(i18n.update)
                              : intl.formatMessage(i18n.install)}
                    </Button>
                  </CardAction>
                </CardHeader>
                <CardContent className="mt-auto flex flex-col gap-2 px-4">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(item.tags ?? []).map((tag) => (
                      <Badge key={tag}>{tag}</Badge>
                    ))}
                  </div>
                  <div className="flex items-center justify-end gap-1 border-t border-border-primary pt-2">
                    {detail?.readme ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => window.open(detail.readme, '_blank')}
                      >
                        <ExternalLink className="size-3.5" />
                        {intl.formatMessage(i18n.openReadme)}
                      </Button>
                    ) : null}
                    {detail?.repository ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => window.open(detail.repository, '_blank')}
                      >
                        <ExternalLink className="size-3.5" />
                        {intl.formatMessage(i18n.openRepository)}
                      </Button>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <BaseModal
        isOpen={!!installTarget}
        widthClassName="w-[760px] max-w-[calc(100vw-32px)]"
        title={
          installTarget
            ? intl.formatMessage(i18n.installTitle, { name: installTarget.name })
            : undefined
        }
        actions={
          <div className="flex items-center justify-end gap-2 border-t border-border-secondary px-8 py-4">
            <Button variant="outline" onClick={closeInstall} disabled={installing}>
              {intl.formatMessage(i18n.cancel)}
            </Button>
            <Button onClick={() => void handleInstall()} disabled={!canConfirm}>
              {installing
                ? intl.formatMessage(i18n.installing)
                : intl.formatMessage(i18n.confirmInstall)}
            </Button>
          </div>
        }
      >
        <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
          {installTarget ? (
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate text-sm font-medium text-text-primary">
                {installTarget.title || installTarget.name}
              </span>
              <Badge tone="neutral">v{installTarget.version}</Badge>
            </div>
          ) : null}

          {oneClick ? (
            <>
              <p className="text-xs leading-5 text-text-secondary">
                {intl.formatMessage(i18n.installAutoNote)}
              </p>
              <div className="space-y-1">
                <p className="text-sm font-medium text-text-primary">
                  {intl.formatMessage(i18n.installLocation)}
                </p>
                <p className="break-all font-mono text-xs leading-5 text-text-secondary">
                  {plannedDir || `${installTarget?.id}@${installTarget?.version}`}
                </p>
              </div>
            </>
          ) : (
            <>
              {installTarget?.install.steps?.length ? (
                <div className="space-y-1">
                  <p className="text-sm font-medium text-text-primary">
                    {intl.formatMessage(i18n.installSteps)}
                  </p>
                  <ul className="space-y-1 text-xs leading-5 text-text-secondary">
                    {installTarget.install.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {installTarget && needsExtensionDir(installTarget) ? (
                <div className="space-y-1">
                  <label
                    className="text-sm font-medium text-text-primary"
                    htmlFor="marketplace-ext-dir"
                  >
                    {intl.formatMessage(i18n.extensionDirLabel)}
                  </label>
                  <Input
                    id="marketplace-ext-dir"
                    value={extensionDir}
                    onChange={(event) => setExtensionDir(event.target.value)}
                    placeholder="C:\\path\\to\\crane-desktop-ops"
                    spellCheck={false}
                  />
                  <p className="text-xs leading-5 text-text-secondary">
                    {intl.formatMessage(i18n.extensionDirHint)}
                  </p>
                </div>
              ) : null}
            </>
          )}

          {installTarget?.ui?.resources?.length ? (
            <p className="rounded-md border border-border-primary bg-background-info/10 px-3 py-2 text-xs leading-5 text-text-primary">
              {intl.formatMessage(i18n.panelHint, {
                panel: installTarget.ui.resources[0].title || installTarget.name,
              })}
            </p>
          ) : null}

          <div className="space-y-1">
            <p className="text-sm font-medium text-text-primary">
              {intl.formatMessage(i18n.commandPreview)}
            </p>            <pre className="whitespace-pre-wrap break-all rounded-md bg-background-tertiary px-3 py-2 font-mono text-xs leading-5 text-text-primary">
              {installTarget?.install.cmd ?? 'node'} {resolvedArgs.join(' ')}
            </pre>
          </div>
        </div>
      </BaseModal>
      <SubmitModal
        isOpen={submitOpen}
        onClose={() => setSubmitOpen(false)}
        onSubmitted={() => void load()}
      />
    </FeaturePage>
  );
}
