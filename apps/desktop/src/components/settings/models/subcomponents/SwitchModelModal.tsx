import { useEffect, useState, useCallback, useRef } from 'react';
import { Bot, Check, ExternalLink, Plus, Search } from 'lucide-react';
import { defineMessages, useIntl } from '../../../../i18n';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../ui/dialog';
import { Button } from '../../../ui/button';
import { QUICKSTART_GUIDE_URL } from '../../providers/modal/constants';
import { Input } from '../../../ui/input';
import { Select } from '../../../ui/Select';
import {
  acpListProviderDetails,
  acpReadThinkingEffort,
  acpSaveThinkingEffort,
} from '../../../../acp/providers';
import { useModelAndProvider } from '../../../ModelAndProviderContext';
import type { View } from '../../../../utils/navigationUtils';
import Model, {
  fetchModelReasoning,
  fetchModelsForProviders,
  getProviderMetadata,
} from '../modelInterface';
import ProviderLogo from '../../providers/modal/subcomponents/ProviderLogo';
import { getPredefinedModelsFromEnv, shouldShowPredefinedModels } from '../predefinedModelsUtils';
import type { ProviderDetails, ProviderType, ThinkingEffort } from '../../../../types/providers';
import { trackModelChanged } from '../../../../utils/analytics';
import { addToRecentModels } from '../../../../utils/recentModels';
import { formatTokenCount } from '../../../../utils/usageFormatting';

const i18n = defineMessages({
  otherGroup: {
    id: 'switchModelModal.otherGroup',
    defaultMessage: 'Other',
  },
  badgeFree: {
    id: 'switchModelModal.badgeFree',
    defaultMessage: 'Free',
  },
  accountQuota: {
    id: 'switchModelModal.accountQuota',
    defaultMessage: 'Free tokens left today: {remaining} / {total}',
  },
  accountQuotaExhausted: {
    id: 'switchModelModal.accountQuotaExhausted',
    defaultMessage: 'Free quota used up today — switch to a priced paid model below to continue',
  },
  accountWallet: {
    id: 'switchModelModal.accountWallet',
    defaultMessage: 'Wallet balance: {amount}',
  },
  accountPaidDisabled: {
    id: 'switchModelModal.accountPaidDisabled',
    defaultMessage: 'Paid models are not enabled for this account',
  },
  thinkingEffortOff: {
    id: 'switchModelModal.thinkingEffortOff',
    defaultMessage: 'Off - No extended thinking',
  },
  thinkingLevelLow: {
    id: 'switchModelModal.thinkingLevelLow',
    defaultMessage: 'Low - Better latency, lighter reasoning',
  },
  thinkingLevelHigh: {
    id: 'switchModelModal.thinkingLevelHigh',
    defaultMessage: 'High - Deeper reasoning, higher latency',
  },
  claudeEffortLow: {
    id: 'switchModelModal.claudeEffortLow',
    defaultMessage: 'Low - Minimal thinking, fastest responses',
  },
  claudeEffortMedium: {
    id: 'switchModelModal.claudeEffortMedium',
    defaultMessage: 'Medium - Moderate thinking',
  },
  claudeEffortHigh: {
    id: 'switchModelModal.claudeEffortHigh',
    defaultMessage: 'High - Deep reasoning (default)',
  },
  claudeEffortMax: {
    id: 'switchModelModal.claudeEffortMax',
    defaultMessage: 'Max - No constraints on thinking depth',
  },
  selectModel: {
    id: 'switchModelModal.selectModel',
    defaultMessage: 'Please select a model',
  },
  selectProvider: {
    id: 'switchModelModal.selectProvider',
    defaultMessage: 'Please select a provider',
  },
  selectOrEnterModel: {
    id: 'switchModelModal.selectOrEnterModel',
    defaultMessage: 'Please select or enter a model',
  },
  title: {
    id: 'switchModelModal.title',
    defaultMessage: 'Switch models',
  },
  description: {
    id: 'switchModelModal.description',
    defaultMessage: 'Select a provider and model to use for your conversations.',
  },
  chooseModel: {
    id: 'switchModelModal.chooseModel',
    defaultMessage: 'Choose a model:',
  },
  recommended: {
    id: 'switchModelModal.recommended',
    defaultMessage: 'Recommended',
  },
  thinkingLevel: {
    id: 'switchModelModal.thinkingLevel',
    defaultMessage: 'Thinking Level',
  },
  geminiOnly: {
    id: 'switchModelModal.geminiOnly',
    defaultMessage: '(Gemini 3 models only)',
  },
  selectThinkingLevel: {
    id: 'switchModelModal.selectThinkingLevel',
    defaultMessage: 'Select thinking level',
  },
  useOtherProvider: {
    id: 'switchModelModal.useOtherProvider',
    defaultMessage: 'Use other provider',
  },
  providerPlaceholder: {
    id: 'switchModelModal.providerPlaceholder',
    defaultMessage: 'Provider, type to search',
  },
  localModelsTitle: {
    id: 'switchModelModal.localModelsTitle',
    defaultMessage: 'Local models need to be downloaded first',
  },
  localModelsDescription: {
    id: 'switchModelModal.localModelsDescription',
    defaultMessage:
      'To use local inference, you need to download a model to your computer first. Go to Settings → Models to manage local models.',
  },
  goToSettings: {
    id: 'switchModelModal.goToSettings',
    defaultMessage: 'Go to Settings',
  },
  couldNotContactProvider: {
    id: 'switchModelModal.couldNotContactProvider',
    defaultMessage: 'Could not contact provider',
  },
  checkProviderConfig: {
    id: 'switchModelModal.checkProviderConfig',
    defaultMessage: 'Check your provider configuration in Settings → Providers',
  },
  loadingModels: {
    id: 'switchModelModal.loadingModels',
    defaultMessage: 'Loading models…',
  },
  selectModelPlaceholder: {
    id: 'switchModelModal.selectModelPlaceholder',
    defaultMessage: 'Select a model, type to search',
  },
  customModelName: {
    id: 'switchModelModal.customModelName',
    defaultMessage: 'Custom model name',
  },
  backToModelList: {
    id: 'switchModelModal.backToModelList',
    defaultMessage: 'Back to model list',
  },
  typeModelName: {
    id: 'switchModelModal.typeModelName',
    defaultMessage: 'Type model name here',
  },
  extendedThinking: {
    id: 'switchModelModal.extendedThinking',
    defaultMessage: 'Extended Thinking',
  },
  selectThinkingMode: {
    id: 'switchModelModal.selectThinkingMode',
    defaultMessage: 'Select thinking mode',
  },
  thinkingEffort: {
    id: 'switchModelModal.thinkingEffort',
    defaultMessage: 'Thinking Effort',
  },
  selectEffortLevel: {
    id: 'switchModelModal.selectEffortLevel',
    defaultMessage: 'Select effort level',
  },
  thinkingBudget: {
    id: 'switchModelModal.thinkingBudget',
    defaultMessage: 'Thinking Budget (tokens)',
  },
  quickStartGuide: {
    id: 'switchModelModal.quickStartGuide',
    defaultMessage: 'Quick start guide',
  },
  cancel: {
    id: 'switchModelModal.cancel',
    defaultMessage: 'Cancel',
  },
  selectModelButton: {
    id: 'switchModelModal.selectModelButton',
    defaultMessage: 'Select model',
  },
  selectingModelButton: {
    id: 'switchModelModal.selectingModelButton',
    defaultMessage: 'Switching…',
  },
  enterModelNotListed: {
    id: 'switchModelModal.enterModelNotListed',
    defaultMessage: 'Enter a model not listed...',
  },
  providersLabel: {
    id: 'switchModelModal.providersLabel',
    defaultMessage: 'Providers',
  },
  addProvider: {
    id: 'switchModelModal.addProvider',
    defaultMessage: 'Add provider',
  },
  inUse: {
    id: 'switchModelModal.inUse',
    defaultMessage: 'In use',
  },
  selectProviderHint: {
    id: 'switchModelModal.selectProviderHint',
    defaultMessage: 'Pick a provider on the left to see its models.',
  },
  searchModels: {
    id: 'switchModelModal.searchModels',
    defaultMessage: 'Search models…',
  },
  noModelsFound: {
    id: 'switchModelModal.noModelsFound',
    defaultMessage: 'No models found',
  },
  claudeAdaptive: {
    id: 'switchModelModal.claudeAdaptive',
    defaultMessage: 'Adaptive - Claude decides when and how much to think',
  },
  claudeEnabled: {
    id: 'switchModelModal.claudeEnabled',
    defaultMessage: 'Enabled - Fixed token budget for thinking',
  },
  claudeDisabled: {
    id: 'switchModelModal.claudeDisabled',
    defaultMessage: 'Disabled - No extended thinking',
  },
});

// Thinking effort options are created inside the component to support i18n.

const PREFERRED_MODEL_PATTERNS = [
  /claude-sonnet-4/i,
  /claude-4/i,
  /gpt-4o(?!-mini)/i,
  /claude-3-5-sonnet/i,
  /claude-3\.5-sonnet/i,
  /gpt-4-turbo/i,
  /gpt-4(?!-|o)/i,
  /claude-3-opus/i,
  /claude-3-sonnet/i,
  /gemini-pro/i,
  /llama-3/i,
  /gpt-4o-mini/i,
  /claude-3-haiku/i,
  /gemini/i,
];

function findPreferredModel(
  models: { value: string; label: string; provider: string }[]
): string | null {
  if (models.length === 0) return null;

  const validModels = models.filter(
    (m) => m.value !== 'custom' && m.value !== '__loading__' && !m.value.startsWith('__')
  );

  if (validModels.length === 0) return null;

  for (const pattern of PREFERRED_MODEL_PATTERNS) {
    const match = validModels.find((m) => pattern.test(m.value));
    if (match) {
      return match.value;
    }
  }

  return validModels[0].value;
}

type SwitchModelModalProps = {
  sessionId: string | null;
  onClose: () => void;
  setView: (view: View) => void;
  onModelSelected?: (model: string, provider: string) => void;
  initialProvider?: string | null;
  titleOverride?: string;
  /** 提供时「添加供应商」交给调用方处理（就地开表单），否则跳转供应商页。 */
  onAddProvider?: () => void;
  sessionModel?: string | null;
  sessionProvider?: string | null;
};
export const SwitchModelModal = ({
  sessionId,
  onClose,
  setView,
  onModelSelected,
  initialProvider,
  titleOverride,
  onAddProvider,
  sessionModel,
  sessionProvider,
}: SwitchModelModalProps) => {
  const intl = useIntl();

  const THINKING_EFFORT_OPTIONS: { value: ThinkingEffort; label: string }[] = [
    { value: 'off', label: intl.formatMessage(i18n.thinkingEffortOff) },
    { value: 'low', label: intl.formatMessage(i18n.claudeEffortLow) },
    { value: 'medium', label: intl.formatMessage(i18n.claudeEffortMedium) },
    { value: 'high', label: intl.formatMessage(i18n.claudeEffortHigh) },
    { value: 'max', label: intl.formatMessage(i18n.claudeEffortMax) },
  ];

  const {
    changeModel,
    currentModel: configModel,
    currentProvider: configProvider,
  } = useModelAndProvider();
  // Use session-specific model/provider if available, otherwise fall back to config defaults
  const currentModel = sessionModel ?? configModel;
  const currentProvider = sessionProvider ?? configProvider;
  type ModelOption = {
    value: string;
    label: string;
    provider: string;
    isDisabled?: boolean;
    reasoning?: boolean;
    /** 账号模型：是否免费，以及每百万 token 的费率（微单位）。 */
    free?: boolean;
    /** 账号模型：上游厂商展示名（如 DeepSeek / 智谱），用于区分同名模型。 */
    vendor?: string;
    /** 真实上下文窗口：优先取引擎解析值，账号模型取云端目录声明值。 */
    contextLimit?: number;
    inputMicrosPerMillion?: number;
    outputMicrosPerMillion?: number;
  };
  const [modelOptions, setModelOptions] = useState<{ label?: string; options: ModelOption[] }[]>(
    []
  );
  const [provider, setProvider] = useState<string | null>(
    initialProvider || currentProvider || null
  );
  const [model, setModel] = useState<string>(
    initialProvider && initialProvider !== currentProvider ? '' : currentModel || ''
  );
  const [isCustomModel, setIsCustomModel] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [validationErrors, setValidationErrors] = useState({
    provider: '',
    model: '',
  });
  const [isValid, setIsValid] = useState(true);
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [usePredefinedModels] = useState(shouldShowPredefinedModels());
  const [selectedPredefinedModel, setSelectedPredefinedModel] = useState<Model | null>(null);
  const [predefinedModels, setPredefinedModels] = useState<Model[]>([]);
  const [loadingModels, setLoadingModels] = useState<boolean>(false);
  const [userClearedModel, setUserClearedModel] = useState(false);
  const [providerErrors, setProviderErrors] = useState<Record<string, string>>({});
  const [providerWarnings, setProviderWarnings] = useState<Record<string, string>>({});
  // 账号模型目录的免费/费率元数据，用于在模型行加徽章。
  const [accountCatalog, setAccountCatalog] = useState<{
    providerName: string;
    currency: string;
    allowPaid: boolean;
    freeQuota: { dailyTokens: number; usedTokens: number; remainingTokens: number } | null;
    wallet: { balanceMicros: number; availableMicros: number };
    byId: Record<
      string,
      { free: boolean; vendor?: string; contextWindow?: number; input: number; output: number }
    >;
  } | null>(null);
  const [activeProvidersList, setActiveProvidersList] = useState<ProviderDetails[]>([]);
  const fetchedProviders = useRef<Set<string>>(new Set());
  const reasoningRequestId = useRef(0);
  const [thinkingEffort, setThinkingEffort] = useState<ThinkingEffort | null>(null);
  const [selectedModelReasoning, setSelectedModelReasoning] = useState<boolean | null>(null);

  const modelReasoning = selectedModelReasoning ?? selectedPredefinedModel?.reasoning;
  const showThinkingControl = modelReasoning === true;
  const resolveSelectedModelReasoning = useCallback(
    (providerName: string, modelName: string, fallback?: boolean) => {
      const requestId = ++reasoningRequestId.current;
      setSelectedModelReasoning(fallback ?? null);
      fetchModelReasoning(providerName, modelName, fallback).then((reasoning) => {
        if (requestId === reasoningRequestId.current) {
          setSelectedModelReasoning(reasoning);
        }
      });
    },
    []
  );

  useEffect(() => {
    (async () => {
      try {
        const effort = await acpReadThinkingEffort();
        if (effort) setThinkingEffort(effort);
      } catch (e) {
        console.warn('Could not read thinking effort, using default:', e);
      }
    })();
  }, []);

  useEffect(() => {
    if (!provider || !model) return;

    const selectedOption = modelOptions
      .flatMap((group) => group.options)
      .find((option) => option.provider === provider && option.value === model);

    if (selectedOption) {
      resolveSelectedModelReasoning(provider, model, selectedOption.reasoning);
      return;
    }

    setSelectedModelReasoning(null);
    const timeout = setTimeout(() => {
      resolveSelectedModelReasoning(provider, model);
    }, 400);

    return () => clearTimeout(timeout);
  }, [model, provider, modelOptions, resolveSelectedModelReasoning]);

  // Validate form data
  const validateForm = useCallback(() => {
    const errors = {
      provider: '',
      model: '',
    };
    let formIsValid = true;

    if (usePredefinedModels) {
      if (!selectedPredefinedModel) {
        errors.model = intl.formatMessage(i18n.selectModel);
        formIsValid = false;
      }
    } else {
      if (!provider) {
        errors.provider = intl.formatMessage(i18n.selectProvider);
        formIsValid = false;
      }

      if (!model) {
        errors.model = intl.formatMessage(i18n.selectOrEnterModel);
        formIsValid = false;
      }
    }

    setValidationErrors(errors);
    setIsValid(formIsValid);
    return formIsValid;
  }, [model, provider, usePredefinedModels, selectedPredefinedModel, intl]);

  const handleClose = () => {
    onClose();
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setAttemptedSubmit(true);
    const isFormValid = validateForm();

    if (isFormValid) {
      setSubmitting(true);
      let modelObj: Model;

      if (usePredefinedModels && selectedPredefinedModel) {
        modelObj = selectedPredefinedModel;
      } else {
        const providerMetaData = await getProviderMetadata(provider || '');
        const providerDisplayName = providerMetaData.display_name;
        modelObj = {
          name: model,
          provider: provider,
          subtext: providerDisplayName,
        } as Model;
      }
      modelObj = {
        ...modelObj,
        reasoning: selectedModelReasoning ?? modelObj.reasoning,
      };

      if (showThinkingControl) {
        const effort = thinkingEffort ?? modelObj.request_params?.thinking_effort ?? 'off';
        modelObj = {
          ...modelObj,
          request_params: { ...modelObj.request_params, thinking_effort: effort },
        };
        acpSaveThinkingEffort(effort).catch(console.warn);
      }

      let success: boolean;
      try {
        success = await changeModel(sessionId, modelObj);
      } finally {
        setSubmitting(false);
      }
      if (success) {
        trackModelChanged(modelObj.provider || '', modelObj.name);
        if (currentModel && currentProvider) {
          const current = (await window.electron.getSetting('recentModels')) ?? [];
          await window.electron.setSetting(
            'recentModels',
            addToRecentModels(current, currentProvider, currentModel)
          );
        }
        onModelSelected?.(modelObj.name, modelObj.provider || '');
      }

      onClose();
    }
  };

  // Re-validate when inputs change and after attempted submission
  useEffect(() => {
    if (attemptedSubmit) {
      validateForm();
    }
  }, [attemptedSubmit, validateForm]);

  // Initialize predefined model selection from session/config model.
  // Separate effect so it re-runs when currentModel loads asynchronously.
  useEffect(() => {
    if (!usePredefinedModels || !currentModel) return;
    const models = getPredefinedModelsFromEnv();
    const matchingModel = models.find((m) => m.name === currentModel);
    if (matchingModel) {
      setSelectedPredefinedModel(matchingModel);
      resolveSelectedModelReasoning(
        matchingModel.provider,
        matchingModel.name,
        matchingModel.reasoning
      );
    }
  }, [usePredefinedModels, currentModel, resolveSelectedModelReasoning]);

  // For manual mode: one-time sync of provider/model when session data
  // arrives after the modal has already mounted. Uses a ref so it only
  // fires once and doesn't interfere with user-driven changes (e.g.
  // switching provider clears model intentionally).
  const manualSyncDone = useRef(false);
  useEffect(() => {
    if (usePredefinedModels || manualSyncDone.current) return;
    if (initialProvider && initialProvider !== currentProvider) return;
    if (currentModel && currentProvider) {
      if (!provider) setProvider(currentProvider);
      if (!model) setModel(currentModel);
      manualSyncDone.current = true;
    }
  }, [currentModel, currentProvider, usePredefinedModels, provider, model, initialProvider]);

  useEffect(() => {
    if (usePredefinedModels) {
      const models = getPredefinedModelsFromEnv();
      setPredefinedModels(models);
    }

    (async () => {
      try {
        const providersResponse = await acpListProviderDetails();
        const activeProviders = providersResponse.filter((provider) => provider.is_configured);
        setActiveProvidersList(activeProviders);
      } catch (error: unknown) {
        console.error('Failed to query providers:', error);
      }
    })();
  }, [usePredefinedModels, intl]);

  // 一次性拉取账号模型目录的免费/费率元数据。仅用于账号 provider 的模型行徽章；
  // 未登录或非账号 provider 时保持为空，界面不受影响。
  useEffect(() => {
    if (usePredefinedModels) return;
    let cancelled = false;
    void (async () => {
      try {
        const catalog = await window.electron.account?.modelCatalog?.();
        if (cancelled || !catalog) return;
        const byId: Record<
          string,
          { free: boolean; vendor?: string; contextWindow?: number; input: number; output: number }
        > = {};
        for (const item of catalog.items) {
          byId[item.id] = {
            free: item.free,
            vendor: item.vendor,
            contextWindow: item.contextWindow,
            input: item.inputMicrosPerMillion,
            output: item.outputMicrosPerMillion,
          };
        }
        setAccountCatalog({
          providerName: catalog.providerName,
          currency: catalog.currency,
          allowPaid: catalog.allowPaid,
          freeQuota: catalog.freeQuota,
          wallet: catalog.wallet,
          byId,
        });
      } catch {
        // 徽章是增强信息，取不到就不显示。
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [usePredefinedModels]);

  useEffect(() => {
    if (!provider || usePredefinedModels) return;
    if (fetchedProviders.current.has(provider)) {
      setLoadingModels(false);
      return;
    }

    const activeProvider = activeProvidersList.find((p) => p.name === provider);
    if (!activeProvider) return;

    let cancelled = false;

    (async () => {
      setLoadingModels(true);
      try {
        const results = await fetchModelsForProviders([activeProvider]);

        if (cancelled) return;

        const newGroupedOptions: {
          label?: string;
          options: (ModelOption & { providerType: ProviderType })[];
        }[] = [];
        const newErrors: Record<string, string> = {};
        const newWarnings: Record<string, string> = {};

        results.forEach(({ provider: p, models, error, warning }) => {
          if (warning) {
            newWarnings[p.name] = warning;
          }
          if (error) {
            newErrors[p.name] = error;
            return;
          }

          const modelList = models || [];

          const options: {
            value: string;
            label: string;
            provider: string;
            providerType: ProviderType;
            reasoning?: boolean;
            contextLimit?: number;
          }[] = modelList.map((m) => ({
            value: m.name,
            label: m.name,
            provider: p.name,
            providerType: p.provider_type,
            reasoning: m.reasoning,
            contextLimit: m.context_limit,
          }));

          if (p.provider_type !== 'Custom') {
            options.push({
              value: 'custom',
              label: intl.formatMessage(i18n.enterModelNotListed),
              provider: p.name,
              providerType: p.provider_type,
            });
          }

          if (options.length > 0) {
            // 自定义网关（如 Magpie）：模型 id 带分组前缀（group/…、auto/…），
            // 按 / 前缀拆成带标签的组展示；其余供应商保持单一分组。
            if (p.provider_type === 'Custom' && options.length > 6) {
              const byPrefix = new Map<string, typeof options>();
              for (const option of options) {
                const prefix = option.value.includes('/')
                  ? option.value.split('/')[0]
                  : intl.formatMessage(i18n.otherGroup);
                const bucket = byPrefix.get(prefix);
                if (bucket) {
                  bucket.push(option);
                } else {
                  byPrefix.set(prefix, [option]);
                }
              }
              for (const [label, groupOptions] of byPrefix) {
                newGroupedOptions.push({ label, options: groupOptions });
              }
            } else {
              newGroupedOptions.push({ options });
            }
          }
        });

        setProviderErrors((prev) => {
          const next = { ...prev, ...newErrors };
          if (!newErrors[activeProvider.name]) delete next[activeProvider.name];
          return next;
        });
        setProviderWarnings((prev) => {
          const next = { ...prev, ...newWarnings };
          if (!newWarnings[activeProvider.name]) delete next[activeProvider.name];
          return next;
        });

        setModelOptions((prev) => [...prev, ...newGroupedOptions]);
        setOriginalModelOptions((prev) => [...prev, ...newGroupedOptions]);
        fetchedProviders.current.add(provider);
      } catch (error: unknown) {
        console.error(`Failed to fetch models for ${provider}:`, error);
      } finally {
        if (!cancelled) {
          setLoadingModels(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      setLoadingModels(false);
    };
  }, [provider, activeProvidersList, usePredefinedModels, intl]);

  const filteredModelOptions = provider
    ? modelOptions.filter((group) => group.options[0]?.provider === provider)
    : [];

  // 账号模型的免费/费率徽章：渲染时按 provider 显示名归属查表，避免加载顺序问题。
  const accountBadgeFor = (
    option: ModelOption
  ): { free: boolean; label: string | null } | null => {
    if (!accountCatalog) return null;
    const meta = accountCatalog.byId[option.value];
    if (!meta) return null;
    const p = activeProvidersList.find((entry) => entry.name === option.provider);
    if (!p || p.metadata.display_name !== accountCatalog.providerName) return null;
    if (meta.free) return { free: true, label: null };
    // 微单位/百万 token → 货币单位/百万 token。徽章空间有限，只显示输入价作代表。
    const symbol =
      accountCatalog.currency === 'USD' ? '$' : accountCatalog.currency === 'CNY' ? '¥' : '';
    const perMillion = (micros: number) => {
      const value = micros / 1_000_000;
      const text = value >= 10 ? value.toFixed(0) : value >= 1 ? value.toFixed(1) : value.toFixed(2);
      return `${symbol}${text}/M`;
    };
    const representative = meta.input > 0 ? meta.input : meta.output;
    const label = representative > 0 ? perMillion(representative) : null;
    return { free: false, label };
  };

  // 上游厂商标签：账号目录里带了 vendor 才显示，帮助区分不同上游的同名模型。
  const vendorFor = (option: ModelOption): string | null => {
    if (!accountCatalog) return null;
    const p = activeProvidersList.find((entry) => entry.name === option.provider);
    if (!p || p.metadata.display_name !== accountCatalog.providerName) return null;
    const vendor = accountCatalog.byId[option.value]?.vendor;
    return vendor && vendor.trim() !== '' ? vendor.trim() : null;
  };

  // 上下文窗口：引擎解析值优先，账号目录声明值兜底。选模型时显示真实窗口，
  // 不再让用户对着一个统一 128K 的兜底值猜。
  const contextLimitFor = (option: ModelOption): number | null => {
    if (typeof option.contextLimit === 'number' && option.contextLimit > 0) {
      return option.contextLimit;
    }
    const declared = accountCatalog?.byId[option.value]?.contextWindow;
    return typeof declared === 'number' && declared > 0 ? declared : null;
  };

  useEffect(() => {
    // Don't auto-select if user explicitly cleared the model
    if (!provider || loadingModels || model || isCustomModel || userClearedModel) return;

    // Use saved model from provider config if available
    const providerInfo = activeProvidersList.find((p) => p.name === provider);
    if (providerInfo?.saved_model) {
      setModel(providerInfo.saved_model);
      return;
    }

    const providerModels = modelOptions
      .filter((group) => group.options[0]?.provider === provider)
      .flatMap((group) => group.options);

    if (providerModels.length > 0) {
      const preferredModel = findPreferredModel(providerModels);
      if (preferredModel) {
        setModel(preferredModel);
      }
    }
  }, [
    provider,
    modelOptions,
    loadingModels,
    model,
    isCustomModel,
    userClearedModel,
    activeProvidersList,
  ]);

  const handlePredefinedModelChange = (model: Model) => {
    setSelectedPredefinedModel(model);
    resolveSelectedModelReasoning(model.provider, model.name, model.reasoning);
  };

  // Store the original model options in state, initialized from modelOptions
  const [originalModelOptions, setOriginalModelOptions] =
    useState<{ label?: string; options: ModelOption[] }[]>(modelOptions);

  const handleInputChange = (inputValue: string) => {
    if (!provider) return;

    const trimmedInput = inputValue.trim();

    if (trimmedInput === '') {
      // Reset to original model options when input is cleared
      setModelOptions([...originalModelOptions]); // Create new array to ensure state update
      return;
    }

    // Filter through the original model options to find matches
    const matchingOptions = originalModelOptions
      .map((group) => ({
        label: group.label,
        options: group.options.filter(
          (option) =>
            option.value.toLowerCase().includes(trimmedInput.toLowerCase()) &&
            option.value !== 'custom' // Exclude the "Use custom model" option from search
        ),
      }))
      .filter((group) => group.options.length > 0);

    if (matchingOptions.length > 0) {
      // If we found matches in the existing options, show those
      setModelOptions(matchingOptions);
    } else {
      // If no matches, show the "Use: " option
      const customOption = [
        {
          options: [
            {
              value: trimmedInput,
              label: `Use: "${trimmedInput}"`,
              provider: provider,
            },
          ],
        },
      ];
      setModelOptions(customOption);
    }
  };

  const thinkingEffortControl = showThinkingControl && (
    <div className="mt-2">
      <label className="text-sm text-textSubtle mb-1 block">
        {intl.formatMessage(i18n.thinkingEffort)}
      </label>
      <Select
        options={THINKING_EFFORT_OPTIONS}
        value={THINKING_EFFORT_OPTIONS.find((o) => o.value === (thinkingEffort ?? 'off'))}
        onChange={(newValue: unknown) => {
          const option = newValue as { value: ThinkingEffort; label: string } | null;
          setThinkingEffort(option?.value || 'off');
        }}
        placeholder={intl.formatMessage(i18n.selectEffortLevel)}
      />
    </div>
  );

  return (
    <Dialog open={true} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-[720px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bot size={24} className="text-text-primary" />
            {titleOverride || intl.formatMessage(i18n.title)}
          </DialogTitle>
          <DialogDescription>{intl.formatMessage(i18n.description)}</DialogDescription>
        </DialogHeader>

        {usePredefinedModels ? (
          <div className="flex flex-col gap-4 py-4">
            <div className="space-y-1 max-h-72 overflow-y-auto">
              {predefinedModels.map((predefinedModel) => (
                <button
                  key={predefinedModel.id || predefinedModel.name}
                  type="button"
                  onClick={() => handlePredefinedModelChange(predefinedModel)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                    selectedPredefinedModel?.name === predefinedModel.name
                      ? 'bg-background-secondary text-text-primary'
                      : 'text-text-primary hover:bg-background-secondary/60'
                  }`}
                >
                  <span className="min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="truncate font-medium">
                        {predefinedModel.alias || predefinedModel.name}
                      </span>
                      {predefinedModel.alias?.includes('recommended') && (
                        <span className="shrink-0 rounded-full border border-border-primary bg-background-secondary px-2 py-0.5 text-[11px] text-text-primary">
                          {intl.formatMessage(i18n.recommended)}
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-xs text-text-secondary">
                      {predefinedModel.subtext}
                      <span>•</span>
                      {predefinedModel.provider}
                    </span>
                  </span>
                  {selectedPredefinedModel?.name === predefinedModel.name && (
                    <Check className="h-4 w-4 shrink-0 text-text-info" />
                  )}
                </button>
              ))}
            </div>

            {attemptedSubmit && validationErrors.model && (
              <div className="text-text-danger text-sm">{validationErrors.model}</div>
            )}

            {thinkingEffortControl}
          </div>
        ) : (
          /* 左供应商、右模型：一屏看全，不再级联两次下拉 */
          <div className="grid min-h-[340px] grid-cols-1 gap-4 py-4 sm:grid-cols-[200px_minmax(0,1fr)]">
            <div className="flex min-h-0 flex-col gap-1 sm:border-r sm:border-border-primary sm:pr-3">
              <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-text-secondary">
                {intl.formatMessage(i18n.providersLabel)}
              </p>
              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto sm:max-h-[380px]">
                {activeProvidersList.map((activeProvider) => {
                  const selected = activeProvider.name === provider;
                  return (
                    <button
                      key={activeProvider.name}
                      type="button"
                      onClick={() => {
                        setProvider(activeProvider.name);
                        setModel('');
                        setModelSearch('');
                        setIsCustomModel(false);
                        setUserClearedModel(false);
                        setModelOptions([...originalModelOptions]);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                        selected
                          ? 'bg-background-secondary font-medium text-text-primary'
                          : 'text-text-secondary hover:bg-background-secondary/60'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <ProviderLogo
                          providerName={activeProvider.name}
                          displayName={activeProvider.metadata.display_name}
                          compact
                        />
                        <span className="truncate">{activeProvider.metadata.display_name}</span>
                      </span>
                      {activeProvider.name === currentProvider && (
                        <span className="shrink-0 rounded-full bg-background-info/10 px-1.5 py-0.5 text-[10px] font-medium text-text-info">
                          {intl.formatMessage(i18n.inUse)}
                        </span>
                      )}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    if (onAddProvider) {
                      onAddProvider();
                      return;
                    }
                    setView('ConfigureProviders');
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-text-secondary transition-colors hover:bg-background-secondary/60"
                >
                  <Plus className="h-4 w-4" />
                  {intl.formatMessage(i18n.addProvider)}
                </button>
              </div>
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              {!provider ? (
                <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border-primary px-4 py-8 text-center text-sm text-text-secondary">
                  {intl.formatMessage(i18n.selectProviderHint)}
                </div>
              ) : provider === 'local' &&
                !loadingModels &&
                filteredModelOptions
                  .flatMap((group) => group.options)
                  .filter((option) => option.value !== 'custom').length === 0 ? (
                <div className="rounded-lg border border-border-info/40 bg-background-info/5 p-4">
                  <h3 className="text-sm font-medium text-text-primary">
                    {intl.formatMessage(i18n.localModelsTitle)}
                  </h3>
                  <p className="mt-1 text-sm text-text-secondary">
                    {intl.formatMessage(i18n.localModelsDescription)}
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() => {
                      setView('settings');
                      onClose();
                    }}
                  >
                    {intl.formatMessage(i18n.goToSettings)}
                  </Button>
                </div>
              ) : providerErrors[provider] ? (
                <div className="flex flex-col gap-2">
                  <div className="rounded-lg border border-border-warning/40 bg-background-warning/5 p-3">
                    <h3 className="text-sm font-medium text-text-warning">
                      {intl.formatMessage(i18n.couldNotContactProvider)}
                    </h3>
                    <p className="mt-1 text-sm text-text-secondary">{providerErrors[provider]}</p>
                    <p className="mt-1 text-xs text-text-secondary">
                      {intl.formatMessage(i18n.checkProviderConfig)}
                    </p>
                  </div>
                  <label className="text-xs font-medium text-text-secondary">
                    {intl.formatMessage(i18n.customModelName)}
                  </label>
                  <Input
                    placeholder={intl.formatMessage(i18n.typeModelName)}
                    onChange={(event) => setModel(event.target.value)}
                    value={model}
                  />
                  {attemptedSubmit && validationErrors.model && (
                    <div className="text-text-danger text-sm">{validationErrors.model}</div>
                  )}
                </div>
              ) : isCustomModel ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-text-secondary">
                      {intl.formatMessage(i18n.customModelName)}
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsCustomModel(false)}
                      className="text-xs text-text-secondary hover:text-text-primary"
                    >
                      {intl.formatMessage(i18n.backToModelList)}
                    </button>
                  </div>
                  <Input
                    placeholder={intl.formatMessage(i18n.typeModelName)}
                    onChange={(event) => setModel(event.target.value)}
                    value={model}
                  />
                  {attemptedSubmit && validationErrors.model && (
                    <div className="text-text-danger text-sm">{validationErrors.model}</div>
                  )}
                </div>
              ) : (
                <>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
                    <Input
                      type="search"
                      value={modelSearch}
                      onChange={(event) => {
                        setModelSearch(event.target.value);
                        handleInputChange(event.target.value);
                      }}
                      placeholder={intl.formatMessage(i18n.searchModels)}
                      className="pl-9"
                    />
                  </div>
                  {accountCatalog && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-background-secondary px-3 py-2 text-xs">
                      {accountCatalog.freeQuota &&
                        (accountCatalog.freeQuota.remainingTokens <= 0 ? (
                          <span className="font-medium text-text-danger">
                            {intl.formatMessage(i18n.accountQuotaExhausted)}
                          </span>
                        ) : (
                          <span className="text-text-secondary">
                            {intl.formatMessage(i18n.accountQuota, {
                              remaining: accountCatalog.freeQuota.remainingTokens,
                              total: accountCatalog.freeQuota.dailyTokens,
                            })}
                          </span>
                        ))}
                      <span className="text-text-secondary">
                        {intl.formatMessage(i18n.accountWallet, {
                          amount:
                            (accountCatalog.currency === 'USD'
                              ? '$'
                              : accountCatalog.currency === 'CNY'
                                ? '¥'
                                : '') +
                            (accountCatalog.wallet.availableMicros / 1_000_000).toFixed(2),
                        })}
                      </span>
                      {!accountCatalog.allowPaid && (
                        <span className="text-text-warning">
                          {intl.formatMessage(i18n.accountPaidDisabled)}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto sm:max-h-[300px]">
                    {loadingModels ? (
                      <div className="px-2 py-6 text-center text-sm text-text-secondary">
                        {intl.formatMessage(i18n.loadingModels)}
                      </div>
                    ) : filteredModelOptions.length === 0 ? (
                      <div className="px-2 py-6 text-center text-sm text-text-secondary">
                        {intl.formatMessage(i18n.noModelsFound)}
                      </div>
                    ) : (
                      filteredModelOptions.map((group, groupIndex) => (
                        <div key={group.label ?? `group-${groupIndex}`} className="space-y-0.5">
                          {group.label && (
                            <p className="px-2 pt-2 text-[11px] font-medium uppercase tracking-wide text-text-secondary">
                              {group.label}
                            </p>
                          )}
                          {group.options.map((option) => {
                            const selected = option.value === model && option.provider === provider;
                            return (
                              <button
                                key={`${option.provider}:${option.value}`}
                                type="button"
                                onClick={() => {
                                  if (option.value === 'custom') {
                                    setIsCustomModel(true);
                                    setModel('');
                                    setSelectedModelReasoning(null);
                                    return;
                                  }
                                  setModel(option.value);
                                  setProvider(option.provider);
                                  setIsCustomModel(false);
                                  setUserClearedModel(false);
                                  resolveSelectedModelReasoning(
                                    option.provider,
                                    option.value,
                                    option.reasoning
                                  );
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                                  selected
                                    ? 'bg-background-secondary font-medium text-text-primary'
                                    : 'text-text-primary hover:bg-background-secondary/60'
                                }`}
                              >
                                <span className="flex min-w-0 items-center gap-2">
                                  <span className="truncate">{option.label}</span>
                                  {(() => {
                                    const vendor = vendorFor(option);
                                    if (!vendor) return null;
                                    return (
                                      <span className="shrink-0 truncate text-[11px] text-text-secondary/80">
                                        {vendor}
                                      </span>
                                    );
                                  })()}
                                  {(() => {
                                    const badge = accountBadgeFor(option);
                                    if (!badge) return null;
                                    if (badge.free) {
                                      return (
                                        <span className="shrink-0 rounded-full bg-background-success/12 px-1.5 py-0.5 text-[10px] font-medium text-text-success">
                                          {intl.formatMessage(i18n.badgeFree)}
                                        </span>
                                      );
                                    }
                                    if (!badge.label) return null;
                                    return (
                                      <span className="shrink-0 rounded-full bg-background-secondary px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-text-secondary">
                                        {badge.label}
                                      </span>
                                    );
                                  })()}
                                  {(() => {
                                    const contextLimit = contextLimitFor(option);
                                    if (contextLimit === null) return null;
                                    return (
                                      <span className="shrink-0 rounded-full bg-background-secondary px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-text-secondary">
                                        {formatTokenCount(contextLimit)}
                                      </span>
                                    );
                                  })()}
                                </span>
                                {selected && <Check className="h-4 w-4 shrink-0 text-text-info" />}
                              </button>
                            );
                          })}
                        </div>
                      ))
                    )}
                  </div>
                  {providerWarnings[provider] && (
                    <div className="rounded-lg border border-border-warning/40 bg-background-warning/5 p-3 text-sm text-text-secondary">
                      {providerWarnings[provider]}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setIsCustomModel(true);
                      setModel('');
                    }}
                    className="self-start text-xs text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
                  >
                    {intl.formatMessage(i18n.enterModelNotListed)}
                  </button>
                </>
              )}

              {attemptedSubmit && validationErrors.provider && (
                <div className="text-text-danger text-sm">{validationErrors.provider}</div>
              )}

              {thinkingEffortControl}
            </div>
          </div>
        )}

        <DialogFooter className="pt-4 flex-col sm:flex-row gap-3">
          <a
            href={QUICKSTART_GUIDE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center text-text-secondary hover:text-text-primary text-sm mr-auto"
          >
            <ExternalLink size={14} className="mr-1" />
            {intl.formatMessage(i18n.quickStartGuide)}
          </a>
          {attemptedSubmit && !isValid && (
            <div className="text-sm text-text-danger sm:mr-2 sm:self-center">
              {validationErrors.provider || validationErrors.model}
            </div>
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={handleClose} type="button">
              {intl.formatMessage(i18n.cancel)}
            </Button>
            {/* 不用 disabled：禁用态的 50% 透明度会让深色文字压在半透明绿底上几乎看不清，
                提交中用 aria-busy + 文案提示，点击由 handleSubmit 自己拦。 */}
            <Button onClick={handleSubmit} aria-busy={submitting}>
              {intl.formatMessage(submitting ? i18n.selectingModelButton : i18n.selectModelButton)}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
