import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { KeyRound, Loader2, LogIn, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'react-toastify';
import {
  acpAuthenticateProvider,
  acpDeleteProviderSecret,
  acpListProviderSecrets,
  type ProviderSecretDto,
} from '../../../acp/providers';
import { errorMessage } from '../../../utils/conversionUtils';
import { useModelAndProvider } from '../../ModelAndProviderContext';
import { Button } from '../../ui/button';
import { Badge } from '../../ui/badge';
import { ConfirmationModal } from '../../ui/ConfirmationModal';
import { defineMessages, useIntl } from '../../../i18n';
import { createNavigationHandler } from '../../../utils/navigationUtils';

const i18n = defineMessages({
  title: {
    id: 'authSettings.title',
    defaultMessage: 'Provider Credentials',
  },
  description: {
    id: 'authSettings.description',
    defaultMessage: 'Manage provider credentials stored locally by Crane.',
  },
  loading: {
    id: 'authSettings.loading',
    defaultMessage: 'Loading credentials...',
  },
  empty: {
    id: 'authSettings.empty',
    defaultMessage: 'No locally stored provider credentials were found.',
  },
  emptyHint: {
    id: 'authSettings.emptyHint',
    defaultMessage: 'Credentials are created when you sign in to a provider.',
  },
  goAddProvider: {
    id: 'authSettings.goAddProvider',
    defaultMessage: 'Add a provider',
  },
  failedToLoad: {
    id: 'authSettings.failedToLoad',
    defaultMessage: 'Failed to load provider credentials',
  },
  deleteTitle: {
    id: 'authSettings.deleteTitle',
    defaultMessage: 'Delete credential',
  },
  deleteMessage: {
    id: 'authSettings.deleteMessage',
    defaultMessage: 'Delete the {name} credential for {provider}?',
  },
  activeProviderWarning: {
    id: 'authSettings.activeProviderWarning',
    defaultMessage:
      'This is the active provider. New requests may fail until you configure another credential.',
  },
  delete: {
    id: 'authSettings.delete',
    defaultMessage: 'Delete',
  },
  cancel: {
    id: 'authSettings.cancel',
    defaultMessage: 'Cancel',
  },
  deleted: {
    id: 'authSettings.deleted',
    defaultMessage: 'Credential deleted',
  },
  failedToDelete: {
    id: 'authSettings.failedToDelete',
    defaultMessage: 'Failed to delete credential: {error}',
  },
  storageSecretStore: {
    id: 'authSettings.storageSecretStore',
    defaultMessage: 'Secret store',
  },
  storageProviderCache: {
    id: 'authSettings.storageProviderCache',
    defaultMessage: 'Provider cache',
  },
  expiresAt: {
    id: 'authSettings.expiresAt',
    defaultMessage: 'Expires {date}',
  },
  deleteCredential: {
    id: 'authSettings.deleteCredential',
    defaultMessage: 'Delete credential',
  },
  signIn: {
    id: 'authSettings.signIn',
    defaultMessage: 'Sign in',
  },
  reauthorize: {
    id: 'authSettings.reauthorize',
    defaultMessage: 'Reauthorize',
  },
  signedIn: {
    id: 'authSettings.signedIn',
    defaultMessage: 'Credential configured',
  },
  currentBadge: {
    id: 'authSettings.currentBadge',
    defaultMessage: 'In use',
  },
  failedToConfigure: {
    id: 'authSettings.failedToConfigure',
    defaultMessage: 'Failed to configure credential: {error}',
  },
});

function storageLabel(secret: ProviderSecretDto, intl: ReturnType<typeof useIntl>) {
  if (secret.storage === 'provider_cache') {
    return intl.formatMessage(i18n.storageProviderCache);
  }
  return intl.formatMessage(i18n.storageSecretStore);
}

function expiryLabel(secret: ProviderSecretDto, intl: ReturnType<typeof useIntl>) {
  if (!secret.expiresAt) {
    return null;
  }
  return intl.formatMessage(i18n.expiresAt, {
    date: intl.formatDate(new Date(secret.expiresAt), {
      dateStyle: 'medium',
      timeStyle: 'short',
    }),
  });
}

export default function AuthSettingsSection() {
  const intl = useIntl();
  const navigate = useNavigate();
  const { currentProvider } = useModelAndProvider();
  const [secrets, setSecrets] = useState<ProviderSecretDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [configuringId, setConfiguringId] = useState<string | null>(null);
  const [secretToDelete, setSecretToDelete] = useState<ProviderSecretDto | null>(null);
  const setView = createNavigationHandler(navigate);

  const loadSecrets = useCallback(async () => {
    setLoading(true);
    try {
      const secrets = await acpListProviderSecrets();
      setSecrets(secrets);
    } catch {
      toast.error(intl.formatMessage(i18n.failedToLoad));
      setSecrets([]);
    } finally {
      setLoading(false);
    }
  }, [intl]);

  useEffect(() => {
    loadSecrets();
  }, [loadSecrets]);

  const confirmDelete = async () => {
    if (!secretToDelete) {
      return;
    }

    setDeletingId(secretToDelete.id);
    try {
      await acpDeleteProviderSecret(secretToDelete.id);
      toast.success(intl.formatMessage(i18n.deleted));
      setSecretToDelete(null);
      await loadSecrets();
    } catch (error) {
      toast.error(
        intl.formatMessage(i18n.failedToDelete, {
          error: errorMessage(error, 'Unknown error'),
        })
      );
    } finally {
      setDeletingId(null);
    }
  };

  const configureSecret = async (secret: ProviderSecretDto) => {
    if (!secret.configureProvider) {
      return;
    }

    setConfiguringId(secret.id);
    try {
      await acpAuthenticateProvider(secret.configureProvider);
      toast.success(intl.formatMessage(i18n.signedIn));
      await loadSecrets();
    } catch (error) {
      toast.error(
        intl.formatMessage(i18n.failedToConfigure, {
          error: errorMessage(error, 'Unknown error'),
        })
      );
    } finally {
      setConfiguringId(null);
    }
  };

  const isActiveProvider = secretToDelete?.provider === currentProvider;

  return (
    <section id="auth" className="space-y-3 pr-4">
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold text-text-primary">
          <KeyRound className="h-4 w-4" />
          {intl.formatMessage(i18n.title)}
        </h2>
        <p className="mt-0.5 text-xs text-text-secondary">{intl.formatMessage(i18n.description)}</p>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 rounded-lg border border-border-primary px-3 py-6 text-sm text-text-secondary">
          <Loader2 className="h-4 w-4 animate-spin" />
          {intl.formatMessage(i18n.loading)}
        </div>
      ) : secrets.length === 0 ? (
        <div className="flex flex-col gap-3 rounded-xl border border-dashed border-border-primary px-4 py-6 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium text-text-primary">
              {intl.formatMessage(i18n.empty)}
            </p>
            <p className="mt-0.5 text-xs text-text-secondary">
              {intl.formatMessage(i18n.emptyHint)}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => setView('ConfigureProviders')}>
            <Plus />
            {intl.formatMessage(i18n.goAddProvider)}
          </Button>
        </div>
      ) : (
        <div className="space-y-1.5">
          {secrets.map((secret) => {
            const isCurrent = secret.provider === currentProvider;
            const expired = secret.status === 'expired';
            return (
              <div
                key={secret.id}
                className="flex items-center gap-3 rounded-lg border border-border-primary px-3 py-2.5"
                data-testid="auth-secret-row"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-text-primary">
                      {secret.providerDisplayName}
                    </span>
                    {isCurrent && (
                      <Badge tone="info" dot>
                        {intl.formatMessage(i18n.currentBadge)}
                      </Badge>
                    )}
                    <Badge>{storageLabel(secret, intl)}</Badge>
                    {expiryLabel(secret, intl) && (
                      <Badge tone={expired ? 'danger' : 'success'} dot={expired}>
                        {expiryLabel(secret, intl)}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-xs text-text-secondary">
                    {secret.name}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {secret.canConfigure && secret.configureProvider && (
                    <Button
                      variant={secret.hasSecret || secret.configured ? 'ghost' : 'outline'}
                      size="sm"
                      disabled={configuringId === secret.id}
                      onClick={() => configureSecret(secret)}
                    >
                      {configuringId === secret.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : secret.hasSecret || secret.configured ? (
                        <RefreshCw className="h-4 w-4" />
                      ) : (
                        <LogIn className="h-4 w-4" />
                      )}
                      {secret.hasSecret || secret.configured
                        ? intl.formatMessage(i18n.reauthorize)
                        : intl.formatMessage(i18n.signIn)}
                    </Button>
                  )}
                  {secret.canDelete && (
                    <Button
                      variant="ghost"
                      size="sm"
                      shape="round"
                      className="text-text-secondary hover:text-text-primary"
                      disabled={deletingId === secret.id}
                      onClick={() => setSecretToDelete(secret)}
                      aria-label={intl.formatMessage(i18n.deleteCredential)}
                      title={intl.formatMessage(i18n.deleteCredential)}
                    >
                      {deletingId === secret.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmationModal
        isOpen={!!secretToDelete}
        title={intl.formatMessage(i18n.deleteTitle)}
        message={
          secretToDelete
            ? intl.formatMessage(i18n.deleteMessage, {
                name: secretToDelete.name,
                provider: secretToDelete.providerDisplayName,
              })
            : ''
        }
        detail={isActiveProvider ? intl.formatMessage(i18n.activeProviderWarning) : undefined}
        onConfirm={confirmDelete}
        onCancel={() => setSecretToDelete(null)}
        confirmLabel={intl.formatMessage(i18n.delete)}
        cancelLabel={intl.formatMessage(i18n.cancel)}
        confirmVariant="destructive"
        isSubmitting={!!deletingId}
      />
    </section>
  );
}
