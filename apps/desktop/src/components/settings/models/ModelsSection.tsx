import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Settings2, Sparkles, Wand2 } from 'lucide-react';
import type { CustomProviderConfigDto } from '@aaif/goose-acp-client';
import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../ui/dialog';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';
import ProviderListView from './ProviderListView';
import CustomProviderForm from '../providers/modal/subcomponents/forms/CustomProviderForm';
import ProviderConfigurationModal from '../providers/modal/ProviderConfigurationModal';
import ResetProviderSection from '../reset_provider/ResetProviderSection';
import { SwitchModelModal } from './subcomponents/SwitchModelModal';
import ModelRecommendation from './ModelRecommendation';
import { useModelAndProvider } from '../../ModelAndProviderContext';
import {
  acpCreateCustomProviderFromRequest,
  acpDeleteCustomProvider,
  acpGetCustomProvider,
  acpListSettingsProviderDetails,
  acpReadProviderConfig,
  acpUpdateCustomProviderFromRequest,
} from '../../../acp/providers';
import type { ProviderDetails, UpdateCustomProviderRequest } from '../../../types/providers';
import { isProviderConfigured } from '../../../utils/providers';
import { defineMessages, useIntl } from '../../../i18n';
import type { View } from '../../../utils/navigationUtils';

const i18n = defineMessages({
  currentModel: {
    id: 'modelsSection.currentModel',
    defaultMessage: 'Current model',
  },
  noModelSelected: {
    id: 'modelsSection.noModelSelected',
    defaultMessage: 'No model selected yet',
  },
  switchModel: {
    id: 'modelsSection.switchModel',
    defaultMessage: 'Switch model',
  },
  providerSettings: {
    id: 'modelsSection.providerSettings',
    defaultMessage: 'Provider settings',
  },
  providersTitle: {
    id: 'modelsSection.providersTitle',
    defaultMessage: 'Providers',
  },
  providersSummary: {
    id: 'modelsSection.providersSummary',
    defaultMessage: '{configured} of {total} configured',
  },
  loadingProviders: {
    id: 'modelsSection.loadingProviders',
    defaultMessage: 'Loading providers…',
  },
  addCustomProvider: {
    id: 'modelsSection.addCustomProvider',
    defaultMessage: 'Add custom provider',
  },
  customProviderBadge: {
    id: 'modelsSection.customProviderBadge',
    defaultMessage: 'Custom provider',
  },
  editCustomProvider: {
    id: 'modelsSection.editCustomProvider',
    defaultMessage: 'Edit custom provider',
  },
  resetTitle: {
    id: 'modelsSection.resetTitle',
    defaultMessage: 'Reset Provider and Model',
  },
  resetDescription: {
    id: 'modelsSection.resetDescription',
    defaultMessage: 'Clear your selected model and provider settings to start fresh',
  },
});

interface ModelsSectionProps {
  setView: (view: View) => void;
}

interface EditingCustomProvider {
  id: string;
  config: CustomProviderConfigDto;
  isEditable: boolean;
  isActiveProvider: boolean;
}

/** 把自定义供应商配置映射成表单需要的请求结构（更新时不回填密钥）。 */
function toInitialData(config: CustomProviderConfigDto): UpdateCustomProviderRequest {
  return {
    engine: config.engine,
    display_name: config.displayName,
    api_url: config.apiUrl,
    base_path: config.basePath ?? undefined,
    api_key: '',
    models: config.models ?? [],
    supports_streaming: config.supportsStreaming ?? true,
    requires_auth: config.requiresAuth,
    headers: config.headers ?? undefined,
    catalog_provider_id: config.catalogProviderId ?? undefined,
    toolshim: config.toolshim,
  };
}

export default function ModelsSection({ setView }: ModelsSectionProps) {
  const intl = useIntl();
  const {
    currentModel,
    currentProvider,
    getCurrentModelDisplayName,
    getCurrentProviderDisplayName,
    getCurrentModelAndProvider,
    refreshCurrentModelAndProvider,
  } = useModelAndProvider();

  const [providers, setProviders] = useState<ProviderDetails[]>([]);
  const [loading, setLoading] = useState(true);
  const [modelDisplayName, setModelDisplayName] = useState('');
  const [providerDisplayName, setProviderDisplayName] = useState('');
  const [search, setSearch] = useState('');
  const [editingCustom, setEditingCustom] = useState<EditingCustomProvider | null>(null);
  const [isCustomFormOpen, setIsCustomFormOpen] = useState(false);
  const [configuringProvider, setConfiguringProvider] = useState<ProviderDetails | null>(null);
  const [switchModelOpen, setSwitchModelOpen] = useState(false);
  const [switchModelProvider, setSwitchModelProvider] = useState<string | null>(null);
  const initialLoadDone = useRef(false);

  const loadProviders = useCallback(async () => {
    try {
      const result = await acpListSettingsProviderDetails();
      if (result) {
        // 引擎的 configured 会把“有默认值”也算进去；再读一次已保存字段，
        // 避免默认命令/默认 URL 让供应商看起来已经配置。
        const enriched = await Promise.all(
          result.map(async (provider) => {
            if (
              !provider.is_configured ||
              provider.provider_type === 'Custom' ||
              provider.metadata.config_keys.length === 0
            ) {
              return provider;
            }
            try {
              const fields = await acpReadProviderConfig(provider.name);
              return {
                ...provider,
                has_stored_config: fields.some((field) => field.isSet),
              };
            } catch {
              return { ...provider, has_stored_config: false };
            }
          })
        );
        setProviders(enriched);
        initialLoadDone.current = true;
      }
    } catch (error) {
      console.error('Failed to load providers:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCurrentModel = useCallback(async () => {
    try {
      const [model, provider] = await Promise.all([
        getCurrentModelDisplayName(),
        getCurrentProviderDisplayName(),
      ]);
      setModelDisplayName(model);
      setProviderDisplayName(provider);
    } catch (error) {
      console.error('Error loading model data:', error);
    }
  }, [getCurrentModelDisplayName, getCurrentProviderDisplayName]);

  useEffect(() => {
    loadProviders();
    loadCurrentModel();
  }, [loadProviders, loadCurrentModel]);

  const prevCurrent = useRef<{ model: string | null; provider: string | null }>({
    model: null,
    provider: null,
  });
  useEffect(() => {
    if (
      currentModel !== prevCurrent.current.model ||
      currentProvider !== prevCurrent.current.provider
    ) {
      prevCurrent.current = { model: currentModel, provider: currentProvider };
      loadCurrentModel();
    }
  }, [currentModel, currentProvider, loadCurrentModel]);

  const currentProviderRecord = useMemo(
    () => providers.find((provider) => provider.name === currentProvider) ?? null,
    [providers, currentProvider]
  );

  const configuredCount = useMemo(
    () => providers.filter((provider) => isProviderConfigured(provider)).length,
    [providers]
  );

  const openSwitchModel = useCallback((providerName?: string | null) => {
    setSwitchModelProvider(providerName ?? null);
    setSwitchModelOpen(true);
  }, []);

  const openCreateCustom = useCallback(() => {
    setEditingCustom(null);
    setIsCustomFormOpen(true);
  }, []);

  const openCustomEditor = useCallback(
    async (provider: ProviderDetails) => {
      try {
        const result = await acpGetCustomProvider(provider.name);
        if (!result) return;
        let isActiveProvider = false;
        try {
          const { provider: activeProvider } = await getCurrentModelAndProvider();
          isActiveProvider = provider.name === activeProvider;
        } catch {
          isActiveProvider = false;
        }
        setEditingCustom({
          id: provider.name,
          config: result.provider,
          isEditable: result.editable,
          isActiveProvider,
        });
        setIsCustomFormOpen(true);
      } catch (error) {
        console.error('Failed to load custom provider:', error);
      }
    },
    [getCurrentModelAndProvider]
  );

  const handleConfigureProvider = useCallback(
    (provider: ProviderDetails) => {
      if (provider.provider_type === 'Custom') {
        void openCustomEditor(provider);
        return;
      }
      setConfiguringProvider(provider);
    },
    [openCustomEditor]
  );

  const handleUseProvider = useCallback(
    (provider: ProviderDetails) => {
      if (!isProviderConfigured(provider)) {
        handleConfigureProvider(provider);
        return;
      }
      openSwitchModel(provider.name);
    },
    [handleConfigureProvider, openSwitchModel]
  );

  const closeCustomForm = useCallback(() => {
    setIsCustomFormOpen(false);
    setEditingCustom(null);
  }, []);

  const handleCreateCustomProvider = useCallback(
    async (data: UpdateCustomProviderRequest) => {
      const result = await acpCreateCustomProviderFromRequest(data);
      closeCustomForm();
      await loadProviders();
      openSwitchModel(result.provider_name);
    },
    [closeCustomForm, loadProviders, openSwitchModel]
  );

  const handleUpdateCustomProvider = useCallback(
    async (data: UpdateCustomProviderRequest) => {
      if (!editingCustom) return;
      const providerId = editingCustom.id;
      await acpUpdateCustomProviderFromRequest(providerId, data);
      closeCustomForm();
      await loadProviders();
      await refreshCurrentModelAndProvider();
      openSwitchModel(providerId);
    },
    [editingCustom, closeCustomForm, loadProviders, refreshCurrentModelAndProvider, openSwitchModel]
  );

  const handleDeleteCustomProvider = useCallback(async () => {
    if (!editingCustom) return;
    await acpDeleteCustomProvider(editingCustom.id);
    closeCustomForm();
    await loadProviders();
  }, [editingCustom, closeCustomForm, loadProviders]);

  const handleProviderConfigured = useCallback(
    async (provider: ProviderDetails) => {
      setConfiguringProvider(null);
      await loadProviders();
      openSwitchModel(provider.name);
    },
    [loadProviders, openSwitchModel]
  );

  const handleSwitchModelClosed = useCallback(() => {
    setSwitchModelOpen(false);
    setSwitchModelProvider(null);
    void refreshCurrentModelAndProvider();
    void loadCurrentModel();
  }, [refreshCurrentModelAndProvider, loadCurrentModel]);

  const heroModelName = modelDisplayName || currentModel || '';
  const heroProviderName = providerDisplayName || currentProvider || '';

  return (
    <section id="models" className="space-y-6 pr-4">
      {/* 推荐模型：先给可用模型测速，按响应快慢排序，来源（账号/自定义/本地网关）一目了然 */}
      <ModelRecommendation providers={providers} />

      {/* 当前模型：一眼看到在用的是什么，切换/改配置都在这一屏内完成 */}
      <div className="rounded-xl border border-border-primary bg-background-secondary/40 p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-text-secondary">
              <Bot className="h-3.5 w-3.5" />
              {intl.formatMessage(i18n.currentModel)}
            </p>
            <p className="mt-1 truncate text-2xl font-medium text-text-primary">
              {heroModelName || intl.formatMessage(i18n.noModelSelected)}
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-text-secondary">
              <span>{heroProviderName}</span>
              {currentModel && heroModelName !== currentModel && (
                <code className="rounded bg-background-tertiary px-1.5 py-0.5 text-[11px]">
                  {currentModel}
                </code>
              )}
              {currentProviderRecord?.provider_type === 'Custom' && (
                <span className="inline-flex items-center gap-1 rounded-full bg-background-info/10 px-2 py-0.5 text-[11px] font-medium text-text-info">
                  <Sparkles className="h-3 w-3" />
                  {intl.formatMessage(i18n.customProviderBadge)}
                </span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button onClick={() => openSwitchModel(null)}>
              <Wand2 />
              {intl.formatMessage(i18n.switchModel)}
            </Button>
            {currentProviderRecord && (
              <Button
                variant="outline"
                onClick={() => handleConfigureProvider(currentProviderRecord)}
              >
                <Settings2 />
                {intl.formatMessage(i18n.providerSettings)}
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* 供应商：自定义供应商单独一组并置顶，入口是一颗常驻主按钮 */}
      <div className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-medium text-text-primary">
            {intl.formatMessage(i18n.providersTitle)}
          </h2>
          {!loading && (
            <span className="text-xs text-text-secondary">
              {intl.formatMessage(i18n.providersSummary, {
                configured: configuredCount,
                total: providers.length,
              })}
            </span>
          )}
        </div>
        {loading ? (
          <div className="rounded-lg border border-dashed border-border-primary px-3 py-6 text-center text-sm text-text-secondary">
            {intl.formatMessage(i18n.loadingProviders)}
          </div>
        ) : (
          <ProviderListView
            providers={providers}
            currentProvider={currentProvider}
            search={search}
            onSearchChange={setSearch}
            onCreateCustom={openCreateCustom}
            onUse={handleUseProvider}
            onConfigure={handleConfigureProvider}
          />
        )}
      </div>

      {/* 重置：低频操作，收在最后 */}
      <Card className="pb-2 rounded-lg">
        <CardHeader className="pb-0">
          <CardTitle>{intl.formatMessage(i18n.resetTitle)}</CardTitle>
          <CardDescription>{intl.formatMessage(i18n.resetDescription)}</CardDescription>
        </CardHeader>
        <CardContent className="px-2">
          <ResetProviderSection setView={setView} />
        </CardContent>
      </Card>

      <Dialog
        open={isCustomFormOpen}
        onOpenChange={(open) => {
          if (!open) closeCustomForm();
        }}
      >
        <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {intl.formatMessage(editingCustom ? i18n.editCustomProvider : i18n.addCustomProvider)}
            </DialogTitle>
          </DialogHeader>
          <CustomProviderForm
            initialData={editingCustom ? toInitialData(editingCustom.config) : null}
            isEditable={editingCustom ? editingCustom.isEditable : true}
            isActiveProvider={editingCustom?.isActiveProvider ?? false}
            onSubmit={editingCustom ? handleUpdateCustomProvider : handleCreateCustomProvider}
            onCancel={closeCustomForm}
            onDelete={editingCustom?.isEditable ? handleDeleteCustomProvider : undefined}
          />
        </DialogContent>
      </Dialog>

      {configuringProvider && (
        <ProviderConfigurationModal
          provider={configuringProvider}
          onClose={() => {
            setConfiguringProvider(null);
            void loadProviders();
          }}
          onConfigured={handleProviderConfigured}
        />
      )}

      {switchModelOpen && (
        <SwitchModelModal
          sessionId={null}
          onClose={handleSwitchModelClosed}
          setView={setView}
          initialProvider={switchModelProvider}
          onAddProvider={() => {
            setSwitchModelOpen(false);
            setSwitchModelProvider(null);
            openCreateCustom();
          }}
        />
      )}
    </section>
  );
}
