import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../ui/button';
import { defineMessages, useIntl } from '../../../i18n';
import { useTheme } from '../../../contexts/ThemeContext';
import type {
  FrostedBackgroundState,
  FrostedBuiltinBackground,
} from '../../../types/frostedBackground';

const i18n = defineMessages({
  title: {
    id: 'settings.frostedBackground.title',
    defaultMessage: 'Frosted background video',
  },
  description: {
    id: 'settings.frostedBackground.description',
    defaultMessage:
      "Used by the frosted theme. Choosing a video copies it into Crane's data folder.",
  },
  choose: {
    id: 'settings.frostedBackground.choose',
    defaultMessage: 'Choose video',
  },
  applying: {
    id: 'settings.frostedBackground.applying',
    defaultMessage: 'Applying video...',
  },
  reset: {
    id: 'settings.frostedBackground.reset',
    defaultMessage: 'Restore default',
  },
  currentCustom: {
    id: 'settings.frostedBackground.currentCustom',
    defaultMessage: 'Custom: {name} ({size})',
  },
  currentDefault: {
    id: 'settings.frostedBackground.currentDefault',
    defaultMessage: 'Using the built-in rain video',
  },
  builtinLabel: {
    id: 'settings.frostedBackground.builtinLabel',
    defaultMessage: 'Built-in backgrounds',
  },
  builtinRain: {
    id: 'settings.frostedBackground.builtinRain',
    defaultMessage: 'Rain',
  },
  builtinGalaxy: {
    id: 'settings.frostedBackground.builtinGalaxy',
    defaultMessage: 'Space cabin',
  },
  currentBuiltin: {
    id: 'settings.frostedBackground.currentBuiltin',
    defaultMessage: 'Built-in: {name}',
  },
  hint: {
    id: 'settings.frostedBackground.hint',
    defaultMessage: 'MP4 or WebM, up to 200 MB. 1080p or lower is recommended.',
  },
  tooLarge: {
    id: 'settings.frostedBackground.tooLarge',
    defaultMessage: 'Video is too large. The limit is {max}.',
  },
  unsupported: {
    id: 'settings.frostedBackground.unsupported',
    defaultMessage: 'Unsupported video format. Use MP4 or WebM.',
  },
  failed: {
    id: 'settings.frostedBackground.failed',
    defaultMessage: 'Failed to update the background video.',
  },
});

function formatBytes(bytes: number): string {
  if (!bytes) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FrostedBackgroundSetting() {
  const intl = useIntl();
  const { userThemePreference } = useTheme();
  const [state, setState] = useState<FrostedBackgroundState>({ mode: 'default' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const next = await window.electron?.frostedBackground?.get();
    if (next) setState(next);
  }, []);

  useEffect(() => {
    void load();
    const handler = (_event: unknown, ...args: unknown[]) => {
      const next = args[0] as FrostedBackgroundState | undefined;
      if (next) setState(next);
    };
    window.electron?.on('frosted-background-changed', handler);
    return () => window.electron?.off('frosted-background-changed', handler);
  }, [load]);

  if (userThemePreference !== 'frosted') {
    return null;
  }

  const handlePick = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await window.electron?.frostedBackground?.pick();
      if (!result) return;
      if (result.ok) {
        setState(result.state);
        return;
      }
      if (result.reason === 'too-large') {
        setError(
          intl.formatMessage(i18n.tooLarge, { max: formatBytes(result.maxBytes ?? 0) })
        );
      } else if (result.reason === 'unsupported') {
        setError(intl.formatMessage(i18n.unsupported));
      } else if (result.reason === 'copy-failed') {
        setError(intl.formatMessage(i18n.failed));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleBuiltin = async (builtin: FrostedBuiltinBackground) => {
    setBusy(true);
    setError(null);
    try {
      const next = await window.electron?.frostedBackground?.setBuiltin(builtin);
      if (next) setState(next);
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await window.electron?.frostedBackground?.clear();
      if (next) setState(next);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="py-3 last:pb-0">
      <h3 className="text-sm font-medium text-text-primary">
        {intl.formatMessage(i18n.title)}
      </h3>
      <p className="mt-0.5 text-xs text-text-secondary">
        {intl.formatMessage(i18n.description)}
      </p>
      <div className="mt-3 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-text-tertiary">
            {intl.formatMessage(i18n.builtinLabel)}
          </span>
          <Button
            variant={
              state.mode === 'default' && (state.builtin ?? 'rain') === 'rain'
                ? 'default'
                : 'outline'
            }
            size="sm"
            shape="pill"
            onClick={() => void handleBuiltin('rain')}
            disabled={busy}
          >
            {intl.formatMessage(i18n.builtinRain)}
          </Button>
          <Button
            variant={
              state.mode === 'default' && state.builtin === 'galaxy' ? 'default' : 'outline'
            }
            size="sm"
            shape="pill"
            onClick={() => void handleBuiltin('galaxy')}
            disabled={busy}
          >
            {intl.formatMessage(i18n.builtinGalaxy)}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            shape="pill"
            onClick={() => void handlePick()}
            disabled={busy}
          >
            {intl.formatMessage(i18n.choose)}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            shape="pill"
            onClick={() => void handleClear()}
            disabled={busy || state.mode !== 'custom'}
          >
            {intl.formatMessage(i18n.reset)}
          </Button>
          <span className="text-xs text-text-secondary">
            {busy
              ? intl.formatMessage(i18n.applying)
              : state.mode === 'custom'
                ? intl.formatMessage(i18n.currentCustom, {
                    name: state.originalName ?? state.fileName ?? '',
                    size: formatBytes(state.size ?? 0),
                  })
                : intl.formatMessage(i18n.currentBuiltin, {
                    name:
                      (state.builtin ?? 'rain') === 'galaxy'
                        ? intl.formatMessage(i18n.builtinGalaxy)
                        : intl.formatMessage(i18n.builtinRain),
                  })}
          </span>
        </div>
      </div>
      <p className="mt-1.5 text-xs text-text-tertiary">{intl.formatMessage(i18n.hint)}</p>
      {error && <p className="mt-1 text-xs text-text-danger">{error}</p>}
    </div>
  );
}
