import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Check, ChevronRight, Globe2, LogIn, LogOut, Moon, Settings, Sun } from 'lucide-react';
import { toast } from 'react-toastify';

import { defineMessages, useIntl } from '../../i18n';
import { useTheme } from '../../contexts/ThemeContext';
import type { LanguageSetting } from '../../utils/settings';
import { Button } from '../ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Input } from '../ui/input';
import { cn } from '../../utils';

type AccountStatusView = Awaited<ReturnType<typeof window.electron.account.status>>;

const i18n = defineMessages({
  configure: { id: 'accountMenu.configure', defaultMessage: 'Configure' },
  accountBalance: { id: 'accountMenu.accountBalance', defaultMessage: 'Account & balance' },
  language: { id: 'accountMenu.language', defaultMessage: 'Language' },
  theme: { id: 'accountMenu.theme', defaultMessage: 'Theme' },
  settings: { id: 'accountMenu.settings', defaultMessage: 'Settings' },
  login: { id: 'accountMenu.login', defaultMessage: 'Sign in / Sign up' },
  logout: { id: 'accountMenu.logout', defaultMessage: 'Sign out' },
  balance: { id: 'accountMenu.balance', defaultMessage: 'Balance {balance}' },
  balanceUnknown: { id: 'accountMenu.balanceUnknown', defaultMessage: 'Balance --' },
  loginTitle: { id: 'accountMenu.loginTitle', defaultMessage: 'Sign in to Crane' },
  loginDescription: {
    id: 'accountMenu.loginDescription',
    defaultMessage: 'Sign in once; this desktop connects automatically for your phone.',
  },
  email: { id: 'accountMenu.email', defaultMessage: 'Email' },
  password: { id: 'accountMenu.password', defaultMessage: 'Password' },
  submit: { id: 'accountMenu.submit', defaultMessage: 'Sign in / Sign up' },
  submitting: { id: 'accountMenu.submitting', defaultMessage: 'Signing in...' },
  loginFailed: {
    id: 'accountMenu.loginFailed',
    defaultMessage: 'Sign-in failed. Check the email and password.',
  },
  light: { id: 'accountMenu.light', defaultMessage: 'Light' },
  dark: { id: 'accountMenu.dark', defaultMessage: 'Dark' },
  system: { id: 'accountMenu.system', defaultMessage: 'System' },
  moreLanguages: { id: 'accountMenu.moreLanguages', defaultMessage: 'More languages…' },
  cancel: { id: 'accountMenu.cancel', defaultMessage: 'Cancel' },
});

const LANGUAGES: Array<{ id: LanguageSetting; label: string }> = [
  { id: 'zh-CN', label: '简体中文' },
  { id: 'zh-TW', label: '繁體中文' },
  { id: 'en', label: 'English' },
  { id: 'ja', label: '日本語' },
  { id: 'ko', label: '한국어' },
  { id: 'es', label: 'Español' },
  { id: 'fr', label: 'Français' },
  { id: 'de', label: 'Deutsch' },
  { id: 'ru', label: 'Русский' },
];

function formatBalance(
  balance: number | null | undefined,
  currency: string | undefined
): string | null {
  if (typeof balance !== 'number' || !Number.isFinite(balance)) return null;
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency ?? 'CNY',
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(balance);
  } catch {
    return `¥${balance.toFixed(2)}`;
  }
}

export default function AccountMenu({ collapsed = false }: { collapsed?: boolean }) {
  const intl = useIntl();
  const navigate = useNavigate();
  const { userThemePreference, setUserThemePreference } = useTheme();
  const [account, setAccount] = useState<AccountStatusView | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [language, setLanguage] = useState<LanguageSetting>('zh-CN');

  const accountApi = window.electron?.account;
  const refreshInFlight = useRef(false);

  const refresh = useCallback(async () => {
    if (!accountApi || refreshInFlight.current) return;
    refreshInFlight.current = true;
    try {
      setAccount(await accountApi.status());
    } catch {
      // Keep the last known state; a transient IPC/network error must not flash
      // the sidebar into the signed-out menu.
      setAccount((current) => current ?? { isLoggedIn: false });
    } finally {
      refreshInFlight.current = false;
    }
  }, [accountApi]);

  useEffect(() => {
    void refresh();
    void window.electron
      .getSetting('language')
      .then((value) => setLanguage(value))
      .catch(() => undefined);
    const off = accountApi?.onStatus(setAccount);
    const timer = window.setInterval(() => void refresh(), 30_000);
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      off?.();
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh, accountApi]);

  const nickname = useMemo(() => {
    if (!account?.isLoggedIn) return '';
    return account.nickname || account.email?.split('@')[0] || 'Crane';
  }, [account]);

  const balance = formatBalance(account?.balance, account?.currency);

  const submitLogin = async () => {
    if (!accountApi) {
      setError(intl.formatMessage(i18n.loginFailed));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await accountApi.login({ email: email.trim(), password });
      setAccount(next);
      setLoginOpen(false);
      setPassword('');
    } catch {
      setError(intl.formatMessage(i18n.loginFailed));
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    try {
      const next = await accountApi?.logout();
      if (next) setAccount(next);
      toast.success(intl.formatMessage(i18n.logout));
    } catch {
      toast.error(intl.formatMessage(i18n.loginFailed));
    }
  };

  const changeLanguage = async (next: LanguageSetting) => {
    await window.electron.setSetting('language', next);
    setLanguage(next);
    window.electron.reloadApp();
  };

  const trigger = (
    <button
      type="button"
      data-testid="account-menu-trigger"
      className={cn(
        'no-drag flex w-full items-center gap-2 rounded-full px-3 py-2 text-left text-sm font-medium transition-colors',
        'text-text-primary hover:bg-background-tertiary/60',
        collapsed && 'h-10 w-10 justify-center px-0'
      )}
      aria-label={account?.isLoggedIn ? nickname : intl.formatMessage(i18n.configure)}
    >
      {account?.isLoggedIn ? (
        <>
          <span className="grid size-7 flex-shrink-0 place-items-center rounded-full bg-background-tertiary text-xs font-semibold text-text-primary">
            {nickname.slice(0, 1).toUpperCase()}
          </span>
          {!collapsed && (
            <span className="min-w-0 flex-1">
              <span className="block truncate">{nickname}</span>
              <span className="block truncate text-[11px] font-normal text-text-secondary">
                {balance ?? intl.formatMessage(i18n.balanceUnknown)}
              </span>
            </span>
          )}
        </>
      ) : (
        <>
          <Settings className={cn('h-5 w-5 flex-shrink-0 text-text-secondary', collapsed && 'h-5 w-5')} />
          {!collapsed && <span className="truncate">{intl.formatMessage(i18n.configure)}</span>}
        </>
      )}
    </button>
  );

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent side={collapsed ? 'right' : 'top'} align="start" className="w-56">
          {account?.isLoggedIn && (
            <>
              <DropdownMenuItem
                onSelect={() => navigate('/settings', { state: { section: 'remote' } })}
              >
                <Globe2 className="h-4 w-4" />
                {intl.formatMessage(i18n.accountBalance)}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}

          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Globe2 className="h-4 w-4" />
              {intl.formatMessage(i18n.language)}
              <ChevronRight className="ml-auto h-4 w-4" />
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {LANGUAGES.map((item) => (
                <DropdownMenuItem key={item.id} onSelect={() => void changeLanguage(item.id)}>
                  {language === item.id ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    <span className="h-4 w-4" />
                  )}
                  {item.label}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => navigate('/settings', { state: { section: 'app' } })}
              >
                {intl.formatMessage(i18n.moreLanguages)}
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              {userThemePreference === 'dark' ? (
                <Moon className="h-4 w-4" />
              ) : (
                <Sun className="h-4 w-4" />
              )}
              {intl.formatMessage(i18n.theme)}
              <ChevronRight className="ml-auto h-4 w-4" />
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem onSelect={() => setUserThemePreference('light')}>
                {userThemePreference === 'light' ? (
                  <Check className="h-4 w-4" />
                ) : (
                  <span className="h-4 w-4" />
                )}
                {intl.formatMessage(i18n.light)}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setUserThemePreference('dark')}>
                {userThemePreference === 'dark' ? (
                  <Check className="h-4 w-4" />
                ) : (
                  <span className="h-4 w-4" />
                )}
                {intl.formatMessage(i18n.dark)}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setUserThemePreference('system')}>
                {userThemePreference === 'system' ? (
                  <Check className="h-4 w-4" />
                ) : (
                  <span className="h-4 w-4" />
                )}
                {intl.formatMessage(i18n.system)}
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuItem onSelect={() => navigate('/settings')}>
            <Settings className="h-4 w-4" />
            {intl.formatMessage(i18n.settings)}
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          {account?.isLoggedIn ? (
            <DropdownMenuItem data-testid="account-menu-logout" onSelect={() => void logout()}>
              <LogOut className="h-4 w-4" />
              {intl.formatMessage(i18n.logout)}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem data-testid="account-menu-login" onSelect={() => setLoginOpen(true)}>
              <LogIn className="h-4 w-4" />
              {intl.formatMessage(i18n.login)}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        open={loginOpen}
        onOpenChange={(open) => {
          setLoginOpen(open);
          if (!open) {
            setError(null);
            setPassword('');
          }
        }}
      >
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>{intl.formatMessage(i18n.loginTitle)}</DialogTitle>
            <DialogDescription>{intl.formatMessage(i18n.loginDescription)}</DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submitLogin();
            }}
          >
            <label className="grid gap-1 text-sm">
              <span className="text-text-secondary">{intl.formatMessage(i18n.email)}</span>
              <Input
                type="email"
                data-testid="account-login-email"
                autoComplete="username"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <label className="grid gap-1 text-sm">
              <span className="text-text-secondary">{intl.formatMessage(i18n.password)}</span>
              <Input
                type="password"
                data-testid="account-login-password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {error && (
              <div data-testid="account-login-error" className="text-sm text-text-danger">
                {error}
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setLoginOpen(false)}>
                {intl.formatMessage(i18n.cancel)}
              </Button>
              <Button
                type="submit"
                data-testid="account-login-submit"
                disabled={busy || !email || !password}
              >
                {intl.formatMessage(busy ? i18n.submitting : i18n.submit)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
