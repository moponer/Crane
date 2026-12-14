import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  Cpu,
  Globe2,
  Gauge,
  Loader2,
  LogIn,
  Plus,
  RefreshCw,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { toast } from 'react-toastify';

import { defineMessages, useIntl } from '../../../i18n';
import { cn } from '../../../utils';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';
import { Input } from '../../ui/input';

type RemoteHostStatusView = Awaited<ReturnType<typeof window.electron.remoteHost.status>>;
type RemoteHostAccountView = Awaited<ReturnType<typeof window.electron.remoteHost.account>>;

type ModelsView = {
  defaultModelId?: string | null;
  allowPaid?: boolean;
  freeQuota?: { dailyTokens: number; usedTokens: number; remainingTokens: number };
  wallet?: { availableMicros?: number; balanceMicros?: number; currency?: string };
  items?: Array<{
    id: string;
    name?: string;
    description?: string;
    free?: boolean;
    available?: boolean;
    capabilities?: string[];
    pricing?: { inputMicrosPerMillion?: number; outputMicrosPerMillion?: number };
  }>;
};
type UsageView = {
  items?: Array<{
    model_id?: string;
    status?: string;
    total_tokens?: number;
    cost_micros?: number;
    created_at?: string;
  }>;
};

const i18n = defineMessages({
  title: { id: 'remoteHost.title', defaultMessage: 'Crane account' },
  description: {
    id: 'remoteHost.description',
    defaultMessage:
      'Sign in once. This desktop connects automatically so your phone can send tasks here; no remote configuration is needed.',
  },
  account: { id: 'remoteHost.account', defaultMessage: 'Account email' },
  password: { id: 'remoteHost.password', defaultMessage: 'Password' },
  hostName: { id: 'remoteHost.hostName', defaultMessage: 'Desktop name' },
  baseUrl: { id: 'remoteHost.baseUrl', defaultMessage: 'Remote service URL' },
  workspaces: { id: 'remoteHost.workspaces', defaultMessage: 'Allowed workspaces' },
  addWorkspace: { id: 'remoteHost.addWorkspace', defaultMessage: 'Add folder' },
  noWorkspaces: {
    id: 'remoteHost.noWorkspaces',
    defaultMessage: 'Defaults to the most recent project folder.',
  },
  signIn: { id: 'remoteHost.signIn', defaultMessage: 'Sign in' },
  signingIn: { id: 'remoteHost.signingIn', defaultMessage: 'Signing in...' },
  disable: { id: 'remoteHost.disable', defaultMessage: 'Disable' },
  revoke: { id: 'remoteHost.revoke', defaultMessage: 'Sign out and revoke' },
  reconnect: { id: 'remoteHost.reconnect', defaultMessage: 'Reconnect' },
  status: { id: 'remoteHost.status', defaultMessage: 'Desktop status' },
  deviceId: { id: 'remoteHost.deviceId', defaultMessage: 'Device ID' },
  signedInAs: { id: 'remoteHost.signedInAs', defaultMessage: 'Signed in as {account}' },
  stateDisabled: { id: 'remoteHost.state.disabled', defaultMessage: 'Disabled' },
  stateConnecting: { id: 'remoteHost.state.connecting', defaultMessage: 'Connecting' },
  stateOnline: { id: 'remoteHost.state.online', defaultMessage: 'Ready for your phone' },
  stateReconnecting: { id: 'remoteHost.state.reconnecting', defaultMessage: 'Reconnecting' },
  stateAuth: { id: 'remoteHost.state.authRequired', defaultMessage: 'Sign-in required' },
  stateRevoked: { id: 'remoteHost.state.revoked', defaultMessage: 'Signed out' },
  stateError: { id: 'remoteHost.state.error', defaultMessage: 'Error' },
  peers: {
    id: 'remoteHost.peers',
    defaultMessage: '{count, plural, =0 {No connected devices} one {1 connected device} other {# connected devices}}',
  },
  loginFailed: { id: 'remoteHost.loginFailed', defaultMessage: 'Sign-in failed' },
  actionFailed: { id: 'remoteHost.actionFailed', defaultMessage: 'Account action failed' },
  revokeConfirm: {
    id: 'remoteHost.revokeConfirm',
    defaultMessage:
      'Sign out this desktop? The device credentials are deleted and the phone loses access.',
  },
  apiUnavailable: {
    id: 'remoteHost.apiUnavailable',
    defaultMessage:
      'The Remote Host bridge is not loaded. Fully restart Crane (not just reload the window).',
  },
  quota: { id: 'remoteHost.quota', defaultMessage: 'Free quota today' },
  balance: { id: 'remoteHost.balance', defaultMessage: 'Balance' },
  modelsTitle: { id: 'remoteHost.modelsTitle', defaultMessage: 'Models from your account' },
  modelFree: { id: 'remoteHost.modelFree', defaultMessage: 'Free' },
  modelDefault: { id: 'remoteHost.modelDefault', defaultMessage: 'Default' },
  modelUnavailable: {
    id: 'remoteHost.modelUnavailable',
    defaultMessage: 'Insufficient balance',
  },
  modelPrice: {
    id: 'remoteHost.modelPrice',
    defaultMessage: '¥{input} / M input · ¥{output} / M output',
  },
  modelEmpty: { id: 'remoteHost.modelEmpty', defaultMessage: 'No models available.' },
  quotaValue: {
    id: 'remoteHost.quotaValue',
    defaultMessage: '{remaining} of {daily} tokens left ({used} used)',
  },
  defaultModel: { id: 'remoteHost.defaultModel', defaultMessage: 'Default model' },
  paidEnabled: { id: 'remoteHost.paidEnabled', defaultMessage: 'Paid models allowed' },
  paidDisabled: { id: 'remoteHost.paidDisabled', defaultMessage: 'Free models only' },
  device: { id: 'remoteHost.device', defaultMessage: 'Device' },
  modelsFreeGroup: { id: 'remoteHost.modelsFreeGroup', defaultMessage: 'Free models' },
  modelsPaidGroup: { id: 'remoteHost.modelsPaidGroup', defaultMessage: 'Paid models' },
  modelsCount: {
    id: 'remoteHost.modelsCount',
    defaultMessage: '{count, plural, =0 {none} one {# model} other {# models}}',
  },
  modelsShow: { id: 'remoteHost.modelsShow', defaultMessage: 'Show' },
  modelsHide: { id: 'remoteHost.modelsHide', defaultMessage: 'Hide' },
  usageTitle: { id: 'remoteHost.usageTitle', defaultMessage: 'Recent usage' },
  usageEmpty: { id: 'remoteHost.usageEmpty', defaultMessage: 'No usage yet.' },
  usageLine: {
    id: 'remoteHost.usageLine',
    defaultMessage: '{model}: {tokens} tokens',
  },
  advanced: { id: 'remoteHost.advanced', defaultMessage: 'Advanced' },
});

function stateLabel(status: RemoteHostStatusView | null, intl: ReturnType<typeof useIntl>) {
  switch (status?.state) {
    case 'online':
      return intl.formatMessage(i18n.stateOnline);
    case 'connecting':
    case 'starting':
      return intl.formatMessage(i18n.stateConnecting);
    case 'reconnecting':
      return intl.formatMessage(i18n.stateReconnecting);
    case 'auth-required':
      return intl.formatMessage(i18n.stateAuth);
    case 'revoked':
      return intl.formatMessage(i18n.stateRevoked);
    case 'error':
      return intl.formatMessage(i18n.stateError);
    default:
      return intl.formatMessage(i18n.stateDisabled);
  }
}

type ModelItem = NonNullable<ModelsView['items']>[number];

/** 一组模型行（免费/付费）。可折叠的组用按钮切换展开。 */
function ModelGroup({
  intl,
  title,
  items,
  defaultModelId,
  priceText,
  expanded,
  collapsible,
  onToggle,
}: {
  intl: ReturnType<typeof useIntl>;
  title: string;
  items: ModelItem[];
  defaultModelId?: string | null;
  priceText: (micros: number | undefined) => string;
  expanded: boolean;
  collapsible: boolean;
  onToggle?: () => void;
}) {
  if (items.length === 0) return null;
  const visible = !collapsible || expanded;
  return (
    <div className="overflow-hidden rounded-lg border">
      <button
        type="button"
        onClick={collapsible ? onToggle : undefined}
        disabled={!collapsible}
        className={cn(
          'flex w-full items-center gap-2 bg-background-secondary/40 px-3 py-2 text-left',
          collapsible && 'cursor-pointer hover:bg-background-secondary'
        )}
      >
        {collapsible ? (
          <ChevronRight
            className={cn(
              'h-3.5 w-3.5 text-text-tertiary transition-transform',
              expanded && 'rotate-90'
            )}
          />
        ) : null}
        <span className="text-xs font-medium text-text-secondary">{title}</span>
        <span className="text-xs text-text-tertiary">{items.length}</span>
        {collapsible ? (
          <span className="ml-auto text-xs text-text-tertiary">
            {intl.formatMessage(expanded ? i18n.modelsHide : i18n.modelsShow)}
          </span>
        ) : null}
      </button>
      {visible && (
        <ul className="divide-y divide-border-tertiary">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex items-center gap-2 px-3 py-1.5 text-xs"
            >
              <span className="shrink-0 font-medium text-text-primary">
                {item.name || item.id}
              </span>
              <code className="truncate rounded bg-background-tertiary px-1 text-[11px] text-text-secondary">
                {item.id}
              </code>
              {item.id === defaultModelId && (
                <Badge tone="info">{intl.formatMessage(i18n.modelDefault)}</Badge>
              )}
              {item.available === false && (
                <Badge tone="warning">{intl.formatMessage(i18n.modelUnavailable)}</Badge>
              )}
              <span className="ml-auto shrink-0 text-right text-text-tertiary">
                {item.free
                  ? intl.formatMessage(i18n.modelFree)
                  : intl.formatMessage(i18n.modelPrice, {
                      input: priceText(item.pricing?.inputMicrosPerMillion),
                      output: priceText(item.pricing?.outputMicrosPerMillion),
                    })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function RemoteHostSettings() {
  const intl = useIntl();
  const remoteHost = window.electron?.remoteHost;
  const [status, setStatus] = useState<RemoteHostStatusView | null>(null);
  const [account, setAccount] = useState<RemoteHostAccountView | null>(null);
  const [baseUrl, setBaseUrl] = useState('https://hermix.cssso.com');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [showPaid, setShowPaid] = useState(false);

  const loadAccount = useCallback(async () => {
    if (!remoteHost) return;
    try {
      setAccount(await remoteHost.account());
    } catch {
      setAccount({ signedIn: false });
    }
  }, [remoteHost]);

  const refresh = useCallback(async () => {
    if (!remoteHost) return;
    try {
      setStatus(await remoteHost.status());
    } catch {
      // Status is best-effort; the card shows the default state.
    }
  }, [remoteHost]);

  useEffect(() => {
    if (!remoteHost) return;
    void refresh();
    void window.electron
      .getSetting('remoteHost')
      .then((settings) => {
        if (settings.baseUrl) setBaseUrl(settings.baseUrl);
        if (settings.deviceName && settings.deviceName !== 'Crane Desktop') {
          setDeviceName(settings.deviceName);
        }
        if (settings.workspaceRoots?.length) setWorkspaces(settings.workspaceRoots);
      })
      .catch(() => undefined);
    // The phone can add a workspace on its own; the Host pushes the merged
    // list so this page does not show a stale allowlist.
    void remoteHost
      .workspaceRoots()
      .then((roots) => {
        if (roots.length > 0) setWorkspaces(roots);
      })
      .catch(() => undefined);
    const stopStatus = remoteHost.onStatus((next) => {
      setStatus(next);
      if (next.state === 'online') void loadAccount();
    });
    const stopRoots = remoteHost.onWorkspaceRoots((roots) => setWorkspaces(roots));
    return () => {
      stopStatus();
      stopRoots();
    };
  }, [refresh, loadAccount, remoteHost]);

  useEffect(() => {
    if (status?.state === 'online') void loadAccount();
  }, [status?.state, loadAccount]);

  const addWorkspace = async () => {
    const result = await window.electron.directoryChooser();
    if (result.canceled || result.filePaths.length === 0) return;
    setWorkspaces((current) => [...new Set([...current, ...result.filePaths])]);
  };

  const signIn = async () => {
    if (!remoteHost) return;
    setBusy(true);
    try {
      const next = await remoteHost.login({
        baseUrl,
        email,
        password,
        deviceName,
        workspaceRoots: workspaces,
      });
      setStatus(next);
      setPassword('');
      if (next.state === 'online') {
        toast.success(intl.formatMessage(i18n.stateOnline));
        void loadAccount();
      } else if (next.lastErrorCode) {
        toast.error(`${intl.formatMessage(i18n.loginFailed)} (${next.lastErrorCode})`);
      }
    } catch (error) {
      toast.error(
        `${intl.formatMessage(i18n.loginFailed)}: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    if (!remoteHost) return;
    setBusy(true);
    try {
      setStatus(await remoteHost.configure({ enabled: false }));
      setAccount({ signedIn: false });
    } catch {
      toast.error(intl.formatMessage(i18n.actionFailed));
    } finally {
      setBusy(false);
    }
  };

  const reconnect = async () => {
    if (!remoteHost) return;
    setBusy(true);
    try {
      setStatus(
        await remoteHost.configure({
          enabled: true,
          baseUrl,
          deviceName,
          workspaceRoots: workspaces,
        })
      );
      void loadAccount();
    } catch {
      toast.error(intl.formatMessage(i18n.actionFailed));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!remoteHost) return;
    if (!window.confirm(intl.formatMessage(i18n.revokeConfirm))) return;
    setBusy(true);
    try {
      setStatus(await remoteHost.revoke());
      setAccount({ signedIn: false });
    } catch {
      toast.error(intl.formatMessage(i18n.actionFailed));
    } finally {
      setBusy(false);
    }
  };

  const signedIn = account?.signedIn === true;
  const models = (account?.models ?? undefined) as ModelsView | undefined;
  const usage = (account?.usage ?? undefined) as UsageView | undefined;
  const quota = models?.freeQuota;
  const tokenCount = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const usageItems = Array.isArray(usage?.items) ? usage.items : [];
  const modelItems: ModelItem[] = useMemo(
    () => (Array.isArray(models?.items) ? (models.items as ModelItem[]) : []),
    [models]
  );
  const priceText = (micros: number | undefined) =>
    typeof micros === 'number' && Number.isFinite(micros)
      ? (micros / 1_000_000).toFixed(2)
      : '0.00';
  const walletMicros =
    typeof models?.wallet?.availableMicros === 'number'
      ? models.wallet.availableMicros
      : typeof models?.wallet?.balanceMicros === 'number'
        ? models.wallet.balanceMicros
        : undefined;
  const walletBalance =
    walletMicros === undefined ? null : (walletMicros / 1_000_000).toFixed(2);
  const quotaPercent = (() => {
    if (!quota) return 0;
    const daily = tokenCount(quota.dailyTokens);
    if (daily <= 0) return 0;
    const remaining = Math.min(tokenCount(quota.remainingTokens), daily);
    return Math.round((remaining / daily) * 100);
  })();
  const { freeModels, paidModels } = useMemo(() => {
    const free: ModelsView['items'] = [];
    const paid: ModelsView['items'] = [];
    for (const item of modelItems) {
      (item.free ? free : paid).push(item);
    }
    return { freeModels: free, paidModels: paid };
  }, [modelItems]);
  const needsLogin = !signedIn || status?.state === 'revoked' || status?.state === 'auth-required';
  const registered = status?.device !== undefined;

  return (
    <div className="space-y-4 pb-8">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Globe2 className="h-5 w-5 text-text-secondary" />
            {intl.formatMessage(i18n.title)}
          </CardTitle>
          <CardDescription>{intl.formatMessage(i18n.description)}</CardDescription>
        </CardHeader>
        <CardContent className="@container space-y-4">
          {!remoteHost && (
            <div className="rounded-md border border-border-warning/40 bg-background-warning/10 px-3 py-2 text-sm text-text-warning">
              {intl.formatMessage(i18n.apiUnavailable)}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-text-secondary">{intl.formatMessage(i18n.status)}:</span>
            <Badge tone={status?.state === 'online' ? 'success' : 'neutral'}>
              {stateLabel(status, intl)}
            </Badge>
            {status?.lastErrorCode && (
              <span className="text-xs text-text-secondary">{status.lastErrorCode}</span>
            )}
            <span className="text-text-secondary">
              {intl.formatMessage(i18n.peers, { count: status?.peers.length ?? 0 })}
            </span>
          </div>

          {needsLogin ? (
            <div className="grid max-w-md gap-3">
              <label className="grid gap-1 text-sm">
                <span className="text-text-secondary">{intl.formatMessage(i18n.account)}</span>
                <Input
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-text-secondary">{intl.formatMessage(i18n.password)}</span>
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
              <Button
                type="button"
                disabled={!remoteHost || busy || !email || !password}
                onClick={() => void signIn()}
              >
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <LogIn className="h-4 w-4" />
                )}
                {intl.formatMessage(busy ? i18n.signingIn : i18n.signIn)}
              </Button>
            </div>
          ) : (
            <div className="space-y-5">
              {account?.email && (
                <div className="text-sm text-text-secondary">
                  {intl.formatMessage(i18n.signedInAs, { account: account.email })}
                </div>
              )}

              {/* Overview metrics: wallet, quota, default model, device. */}
              <div className="grid gap-3 @lg:grid-cols-2 @3xl:grid-cols-4">
                {walletBalance !== null && (
                  <div className="rounded-lg border bg-background-secondary/40 px-4 py-3">
                    <div className="flex items-center gap-1.5 text-xs text-text-secondary">
                      <Wallet className="h-3.5 w-3.5" />
                      {intl.formatMessage(i18n.balance)}
                    </div>
                    <div className="mt-1 text-lg font-semibold tabular-nums text-text-primary">
                      ¥{walletBalance}
                    </div>
                  </div>
                )}

                {quota && (
                  <div className="rounded-lg border bg-background-secondary/40 px-4 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs text-text-secondary">
                        <Gauge className="h-3.5 w-3.5" />
                        {intl.formatMessage(i18n.quota)}
                      </div>
                      <span className="text-xs tabular-nums text-text-tertiary">
                        {quotaPercent}%
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-background-tertiary">
                      <div
                        className="h-full rounded-full bg-background-info transition-[width]"
                        style={{ width: `${quotaPercent}%` }}
                      />
                    </div>
                    <div className="mt-2 text-xs text-text-secondary">
                      {intl.formatMessage(i18n.quotaValue, {
                        remaining: tokenCount(quota.remainingTokens).toLocaleString(),
                        daily: tokenCount(quota.dailyTokens).toLocaleString(),
                        used: tokenCount(quota.usedTokens).toLocaleString(),
                      })}
                    </div>
                  </div>
                )}

                {models?.defaultModelId && (
                  <div className="rounded-lg border bg-background-secondary/40 px-4 py-3">
                    <div className="flex items-center gap-1.5 text-xs text-text-secondary">
                      <Cpu className="h-3.5 w-3.5" />
                      {intl.formatMessage(i18n.defaultModel)}
                    </div>
                    <div className="mt-1 truncate text-sm font-medium text-text-primary">
                      {models.items?.find((m) => m.id === models.defaultModelId)?.name ||
                        models.defaultModelId}
                    </div>
                    {models && (
                      <Badge
                        tone={models.allowPaid ? 'info' : 'neutral'}
                        className="mt-1.5"
                      >
                        {intl.formatMessage(
                          models.allowPaid ? i18n.paidEnabled : i18n.paidDisabled
                        )}
                      </Badge>
                    )}
                  </div>
                )}

                {registered && (
                  <div className="rounded-lg border bg-background-secondary/40 px-4 py-3">
                    <div className="text-xs text-text-secondary">
                      {intl.formatMessage(i18n.device)}
                    </div>
                    <div className="mt-1 truncate text-sm font-medium text-text-primary">
                      {status.device?.name}
                    </div>
                    <code className="mt-1 block truncate text-[11px] text-text-tertiary">
                      {status.device?.deviceId}
                    </code>
                  </div>
                )}
              </div>

              {/* Model list split into free / paid groups. */}
              <div className="space-y-3" data-testid="account-model-list">
                <div className="text-sm font-medium text-text-primary">
                  {intl.formatMessage(i18n.modelsTitle)}
                  <span className="ml-2 text-xs font-normal text-text-tertiary">
                    {intl.formatMessage(i18n.modelsCount, { count: modelItems.length })}
                  </span>
                </div>

                {modelItems.length === 0 ? (
                  <div className="text-xs text-text-secondary">
                    {intl.formatMessage(i18n.modelEmpty)}
                  </div>
                ) : (
                  <>
                    <ModelGroup
                      intl={intl}
                      title={intl.formatMessage(i18n.modelsFreeGroup)}
                      items={freeModels}
                      defaultModelId={models?.defaultModelId}
                      priceText={priceText}
                      expanded
                      collapsible={false}
                    />
                    {paidModels.length > 0 && (
                      <ModelGroup
                        intl={intl}
                        title={intl.formatMessage(i18n.modelsPaidGroup)}
                        items={paidModels}
                        defaultModelId={models?.defaultModelId}
                        priceText={priceText}
                        expanded={showPaid || freeModels.length === 0}
                        collapsible={freeModels.length > 0}
                        onToggle={() => setShowPaid((v) => !v)}
                      />
                    )}
                  </>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="text-sm font-medium text-text-primary">
                  {intl.formatMessage(i18n.usageTitle)}
                </div>
                {usageItems.length > 0 ? (
                  <div className="divide-y divide-border-tertiary rounded-lg border text-xs">
                    {usageItems.map((item, index) => (
                      <div
                        key={`${item.created_at ?? index}`}
                        className="flex items-center justify-between gap-2 px-3 py-1.5"
                      >
                        <span className="truncate text-text-secondary">
                          {intl.formatMessage(i18n.usageLine, {
                            model: item.model_id ?? 'model',
                            tokens: tokenCount(item.total_tokens).toLocaleString(),
                          })}
                        </span>
                        {typeof item.cost_micros === 'number' && item.cost_micros > 0 ? (
                          <span className="shrink-0 tabular-nums text-text-tertiary">
                            ${(item.cost_micros / 1_000_000).toFixed(4)}
                          </span>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-text-secondary">
                    {intl.formatMessage(i18n.usageEmpty)}
                  </div>
                )}
              </div>
              {account?.error && (
                <div className="text-xs text-text-warning">
                  {intl.formatMessage(i18n.actionFailed)}: {account.error}
                </div>
              )}
            </div>
          )}

          <details className="rounded-md border px-3 py-2 text-sm">
            <summary className="cursor-pointer text-text-secondary">
              {intl.formatMessage(i18n.advanced)}
            </summary>
            <div className="mt-3 grid gap-3">
              <label className="grid gap-1">
                <span className="text-text-secondary">{intl.formatMessage(i18n.baseUrl)}</span>
                <Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
              </label>
              <label className="grid gap-1">
                <span className="text-text-secondary">{intl.formatMessage(i18n.hostName)}</span>
                <Input
                  value={deviceName}
                  onChange={(event) => setDeviceName(event.target.value)}
                  placeholder="desktop-home"
                />
              </label>
              <div className="grid gap-2">
                <span className="text-text-secondary">
                  {intl.formatMessage(i18n.workspaces)}
                </span>
                {workspaces.length === 0 && (
                  <span className="text-xs text-text-secondary">
                    {intl.formatMessage(i18n.noWorkspaces)}
                  </span>
                )}
                {workspaces.map((root) => (
                  <div
                    key={root}
                    className="flex items-center justify-between gap-2 rounded-md border px-2 py-1"
                  >
                    <code className="truncate text-xs">{root}</code>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={intl.formatMessage(i18n.revoke)}
                      onClick={() =>
                        setWorkspaces((current) => current.filter((item) => item !== root))
                      }
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                <Button type="button" variant="outline" size="sm" onClick={() => void addWorkspace()}>
                  <Plus className="h-4 w-4" />
                  {intl.formatMessage(i18n.addWorkspace)}
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                {registered && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!remoteHost || busy}
                    onClick={() => void reconnect()}
                  >
                    <RefreshCw className="h-4 w-4" />
                    {intl.formatMessage(i18n.reconnect)}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  disabled={!remoteHost || busy}
                  onClick={() => void disable()}
                >
                  {intl.formatMessage(i18n.disable)}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={!remoteHost || busy}
                  onClick={() => void revoke()}
                >
                  <Trash2 className="h-4 w-4" />
                  {intl.formatMessage(i18n.revoke)}
                </Button>
              </div>
            </div>
          </details>
        </CardContent>
      </Card>
    </div>
  );
}
