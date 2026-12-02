import { Plus, Search, Settings2, Zap } from 'lucide-react';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { defineMessages, useIntl } from '../../../i18n';
import type { ProviderDetails } from '../../../types/providers';
import { isProviderConfigured } from '../../../utils/providers';
import { formatProviderDescription } from '../../../utils/providerDescriptions';

const i18n = defineMessages({
  searchPlaceholder: {
    id: 'providerListView.searchPlaceholder',
    defaultMessage: 'Search providers…',
  },
  noMatch: {
    id: 'providerListView.noMatch',
    defaultMessage: 'No providers match "{query}"',
  },
  customSection: {
    id: 'providerListView.customSection',
    defaultMessage: 'Custom providers',
  },
  builtinSection: {
    id: 'providerListView.builtinSection',
    defaultMessage: 'Built-in providers',
  },
  inUse: {
    id: 'providerListView.inUse',
    defaultMessage: 'In use',
  },
  custom: {
    id: 'providerListView.custom',
    defaultMessage: 'Custom',
  },
  configured: {
    id: 'providerListView.configured',
    defaultMessage: 'Configured',
  },
  use: {
    id: 'providerListView.use',
    defaultMessage: 'Use',
  },
  configure: {
    id: 'providerListView.configure',
    defaultMessage: 'Configure',
  },
  edit: {
    id: 'providerListView.edit',
    defaultMessage: 'Edit',
  },
  modelCount: {
    id: 'providerListView.modelCount',
    defaultMessage: '{count, plural, one {# model} other {# models}}',
  },
  defaultModel: {
    id: 'providerListView.defaultModel',
    defaultMessage: 'default {model}',
  },
  customEmptyTitle: {
    id: 'providerListView.customEmptyTitle',
    defaultMessage: 'Bring your own provider',
  },
  customEmptyDescription: {
    id: 'providerListView.customEmptyDescription',
    defaultMessage:
      'Any OpenAI, Anthropic or Ollama compatible gateway works: give it a name, an API URL and the model list.',
  },
  customEmptyAction: {
    id: 'providerListView.customEmptyAction',
    defaultMessage: 'Add a custom provider',
  },
});

const CUSTOM_PROVIDER_TYPE = 'Custom';

function providerSubtitle(provider: ProviderDetails, intl: ReturnType<typeof useIntl>): string {
  if (provider.provider_type === CUSTOM_PROVIDER_TYPE) {
    const parts = [
      intl.formatMessage(i18n.modelCount, { count: provider.metadata.known_models.length }),
    ];
    if (provider.saved_model) {
      parts.push(intl.formatMessage(i18n.defaultModel, { model: provider.saved_model }));
    }
    return parts.join(' · ');
  }
  return formatProviderDescription(provider, intl);
}

function ProviderRow({
  provider,
  isCurrent,
  onUse,
  onConfigure,
}: {
  provider: ProviderDetails;
  isCurrent: boolean;
  onUse: (provider: ProviderDetails) => void;
  onConfigure: (provider: ProviderDetails) => void;
}) {
  const intl = useIntl();
  const isCustom = provider.provider_type === CUSTOM_PROVIDER_TYPE;
  const configured = isProviderConfigured(provider);

  return (
    <div
      className="flex items-center gap-3 rounded-lg border border-border-primary bg-background-primary px-3 py-2.5 transition-colors hover:bg-background-secondary/60"
      data-testid={`provider-row-${provider.name.toLowerCase()}`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium text-text-primary">
            {provider.metadata.display_name || provider.name}
          </span>
          {isCurrent && (
            <Badge tone="info" dot>
              {intl.formatMessage(i18n.inUse)}
            </Badge>
          )}
          {isCustom && <Badge>{intl.formatMessage(i18n.custom)}</Badge>}
          {configured && !isCurrent && (
            <Badge tone="success" dot>
              {intl.formatMessage(i18n.configured)}
            </Badge>
          )}
        </div>
        <div className="mt-0.5 truncate text-xs text-text-secondary">
          {providerSubtitle(provider, intl)}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {configured && (
          <Button size="xs" variant="ghost" onClick={() => onUse(provider)}>
            <Zap />
            {intl.formatMessage(i18n.use)}
          </Button>
        )}
        <Button
          size="xs"
          variant={configured ? 'ghost' : 'outline'}
          onClick={() => onConfigure(provider)}
        >
          <Settings2 />
          {intl.formatMessage(configured ? i18n.edit : i18n.configure)}
        </Button>
      </div>
    </div>
  );
}

export interface ProviderListViewProps {
  providers: ProviderDetails[];
  currentProvider: string | null;
  search: string;
  onSearchChange: (value: string) => void;
  onCreateCustom: () => void;
  onUse: (provider: ProviderDetails) => void;
  onConfigure: (provider: ProviderDetails) => void;
}

export default function ProviderListView({
  providers,
  currentProvider,
  search,
  onSearchChange,
  onCreateCustom,
  onUse,
  onConfigure,
}: ProviderListViewProps) {
  const intl = useIntl();
  const query = search.trim().toLowerCase();
  const matches = (provider: ProviderDetails) =>
    !query ||
    provider.metadata.display_name.toLowerCase().includes(query) ||
    provider.metadata.description.toLowerCase().includes(query) ||
    provider.name.toLowerCase().includes(query);

  const customProviders = providers
    .filter((provider) => provider.provider_type === CUSTOM_PROVIDER_TYPE)
    .filter(matches);
  const builtinProviders = providers
    .filter((provider) => provider.provider_type !== CUSTOM_PROVIDER_TYPE)
    .filter(matches)
    .sort(
      (a, b) =>
        Number(isProviderConfigured(b)) - Number(isProviderConfigured(a)) ||
        a.metadata.display_name.localeCompare(b.metadata.display_name)
    );

  const hasMatches = customProviders.length + builtinProviders.length > 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
          <Input
            type="search"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={intl.formatMessage(i18n.searchPlaceholder)}
            className="pl-9"
            data-testid="provider-search-input"
          />
        </div>
        {(customProviders.length > 0 || query.length > 0) && (
          <Button onClick={onCreateCustom} data-testid="add-custom-provider-button">
            <Plus />
            {intl.formatMessage(i18n.customEmptyAction)}
          </Button>
        )}      </div>

      {!hasMatches && query && (
        <div className="rounded-lg border border-dashed border-border-primary px-3 py-6 text-center text-sm text-text-secondary">
          {intl.formatMessage(i18n.noMatch, { query: search.trim() })}
        </div>
      )}

      {customProviders.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-xs font-medium uppercase tracking-wide text-text-secondary">
            {intl.formatMessage(i18n.customSection)}
          </h3>
          <div className="space-y-1.5">
            {customProviders.map((provider) => (
              <ProviderRow
                key={provider.name}
                provider={provider}
                isCurrent={provider.name === currentProvider}
                onUse={onUse}
                onConfigure={onConfigure}
              />
            ))}
          </div>
        </section>
      )}

      {customProviders.length === 0 && !query && (
        <div
          className="flex flex-col gap-3 rounded-xl border border-dashed border-border-info/50 bg-background-info/5 p-4 sm:flex-row sm:items-center sm:justify-between"
          data-testid="custom-provider-empty-state"
        >
          <div>
            <p className="text-sm font-medium text-text-primary">
              {intl.formatMessage(i18n.customEmptyTitle)}
            </p>
            <p className="mt-0.5 text-xs text-text-secondary">
              {intl.formatMessage(i18n.customEmptyDescription)}
            </p>
          </div>
          <Button variant="outline" onClick={onCreateCustom}>
            <Plus />
            {intl.formatMessage(i18n.customEmptyAction)}
          </Button>
        </div>
      )}

      {builtinProviders.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-xs font-medium uppercase tracking-wide text-text-secondary">
            {intl.formatMessage(i18n.builtinSection)}
          </h3>
          <div className="space-y-1.5">
            {builtinProviders.map((provider) => (
              <ProviderRow
                key={provider.name}
                provider={provider}
                isCurrent={provider.name === currentProvider}
                onUse={onUse}
                onConfigure={onConfigure}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
