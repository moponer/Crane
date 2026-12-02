import { useEffect, useState } from 'react';
import { Bot, Check, Hand, ShieldCheck } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { defineMessages, useIntl } from '../../i18n';
import { acpSetSessionMode } from '../../acp/sessions';
import type { Session } from '../../types/session';
import { toastError } from '../../toasts';
import { cn } from '../../utils';

const i18n = defineMessages({
  label: { id: 'sessionMode.label', defaultMessage: 'Permission mode' },
  auto: { id: 'sessionMode.auto', defaultMessage: 'Autonomous' },
  autoHint: {
    id: 'sessionMode.autoHint',
    defaultMessage: 'Run tools without asking',
  },
  approve: { id: 'sessionMode.approve', defaultMessage: 'Ask every time' },
  approveHint: {
    id: 'sessionMode.approveHint',
    defaultMessage: 'Every tool call needs approval',
  },
  smart: { id: 'sessionMode.smart', defaultMessage: 'Smart approval' },
  smartHint: {
    id: 'sessionMode.smartHint',
    defaultMessage: 'Approve only risky tools',
  },
  failed: {
    id: 'sessionMode.failed',
    defaultMessage: 'Failed to switch permission mode: {error}',
  },
});

interface SessionModeMenuProps {
  session?: Session;
  onSessionChange?: (updater: (session: Session) => Session) => void;
  className?: string;
}

// 权限级别用颜色区分：自主执行（绿）→ 智能审批（橙）→ 每次询问（红）。
const MODE_OPTIONS = [
  { id: 'auto', label: i18n.auto, hint: i18n.autoHint, icon: Bot, iconClass: 'text-text-success' },
  { id: 'approve', label: i18n.approve, hint: i18n.approveHint, icon: Hand, iconClass: 'text-text-danger' },
  { id: 'smart_approve', label: i18n.smart, hint: i18n.smartHint, icon: ShieldCheck, iconClass: 'text-text-warning' },
] as const;

/**
 * Session-scoped permission mode switcher.
 *
 * The engine exposes the current mode on session/create|load and accepts
 * `session/set_mode`; changing the global default only affects new sessions, so
 * this menu is the only way to change an existing conversation.
 */
export default function SessionModeMenu({
  session,
  onSessionChange,
  className,
}: SessionModeMenuProps) {
  const intl = useIntl();
  const [mode, setMode] = useState<string | undefined>(session?.goose_mode);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setMode(session?.goose_mode);
  }, [session?.goose_mode]);

  if (!session?.id || !mode) return null;

  const current = MODE_OPTIONS.find((option) => option.id === mode);
  const CurrentIcon = current?.icon ?? ShieldCheck;

  const handleSelect = async (nextMode: string) => {
    if (nextMode === mode || busy) return;
    const previous = mode;
    setMode(nextMode);
    setBusy(true);
    try {
      await acpSetSessionMode(session.id, nextMode);
      onSessionChange?.((currentSession) => ({
        ...currentSession,
        goose_mode: nextMode as Session['goose_mode'],
      }));
    } catch (error) {
      setMode(previous);
      toastError({
        title: intl.formatMessage(i18n.label),
        msg: intl.formatMessage(i18n.failed, {
          error: error instanceof Error ? error.message : String(error),
        }),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={busy}
          title={intl.formatMessage(i18n.label)}
          className={cn(
            'no-drag flex shrink-0 items-center gap-1 rounded-md border border-border-primary px-1.5 py-0.5 text-[11px] text-text-secondary transition-colors hover:bg-background-secondary hover:text-text-primary disabled:opacity-50',
            className
          )}
        >
          {current ? (
            <CurrentIcon className={cn('size-3', current.iconClass)} />
          ) : (
            <ShieldCheck className="size-3" />
          )}
          <span>{current ? intl.formatMessage(current.label) : mode}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        {MODE_OPTIONS.map((option) => {
          const Icon = option.icon;
          return (
            <DropdownMenuItem
              key={option.id}
              onSelect={() => void handleSelect(option.id)}
              className="items-start gap-2"
            >
              <Icon className={cn('mt-0.5 size-4 shrink-0', option.iconClass)} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-text-primary">
                  {intl.formatMessage(option.label)}
                </span>
                <span className="block text-xs text-text-tertiary">
                  {intl.formatMessage(option.hint)}
                </span>
              </span>
              {mode === option.id && <Check className="mt-0.5 size-4 shrink-0 text-text-info" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
