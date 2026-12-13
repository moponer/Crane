import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { SwitchModelModal } from './SwitchModelModal';
import { IntlTestWrapper } from '../../../../i18n/test-utils';

const renderWithIntl = (ui: React.ReactElement) => render(ui, { wrapper: IntlTestWrapper });

// 「Crane 账号」provider 的模型列表，含两个同名但不同上游的模型。
vi.mock('../../../../acp/providers', () => ({
  acpListProviderDetails: async () => [
    {
      name: 'account',
      provider_type: 'Custom',
      is_configured: true,
      is_available: true,
      visible_in_setup: true,
      deprecated: false,
      uses_acp: false,
      saved_model: null,
      metadata: {
        config_keys: [],
        default_model: 'deepseek-v4.1-flash',
        description: '',
        display_name: 'Crane 账号',
        known_models: [],
        model_doc_link: '',
        name: 'account',
      },
    },
  ],
  acpReadThinkingEffort: async () => null,
  acpSaveThinkingEffort: async () => undefined,
}));

vi.mock('../modelInterface', async () => {
  const actual = await vi.importActual<typeof import('../modelInterface')>('../modelInterface');
  return {
    ...actual,
    fetchModelsForProviders: async (providers: { name: string }[]) =>
      providers.map((p) => ({
        provider: p,
        error: null,
        warning: null,
        models: [
          { name: 'deepseek-v4.1-flash', provider: p.name },
          { name: 'glm-5.3-flash', provider: p.name },
        ],
      })),
    fetchModelReasoning: async () => null,
  };
});

vi.mock('../../../ModelAndProviderContext', () => ({
  useModelAndProvider: () => ({
    changeModel: vi.fn(),
    currentModel: 'deepseek-v4.1-flash',
    currentProvider: 'account',
  }),
}));

vi.mock('../predefinedModelsUtils', () => ({
  getPredefinedModelsFromEnv: () => [],
  shouldShowPredefinedModels: () => false,
}));

vi.mock('../../providers/modal/subcomponents/ProviderLogo', () => ({
  default: () => null,
}));

describe('SwitchModelModal vendor labels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (window as unknown as { electron: unknown }).electron = {
      account: {
        modelCatalog: async () => ({
          providerName: 'Crane 账号',
          currency: 'CNY',
          allowPaid: true,
          freeQuota: null,
          wallet: { balanceMicros: 0, availableMicros: 0 },
          items: [
            { id: 'deepseek-v4.1-flash', free: false, vendor: 'DeepSeek', contextWindow: 1000000, inputMicrosPerMillion: 860000, outputMicrosPerMillion: 860000 },
            { id: 'glm-5.3-flash', free: false, vendor: '智谱', contextWindow: 200000, inputMicrosPerMillion: 690000, outputMicrosPerMillion: 690000 },
          ],
        }),
      },
    };
  });

  it('shows the upstream vendor next to each model', async () => {
    renderWithIntl(
      <SwitchModelModal
        sessionId={null}
        onClose={vi.fn()}
        setView={vi.fn()}
        initialProvider="account"
      />
    );

    // 模型加载是异步的，等两行都出现后再看 vendor 小字。
    const modelRow = await screen.findByText('deepseek-v4.1-flash');
    await waitFor(() => expect(screen.getByText('DeepSeek')).toBeInTheDocument());
    expect(modelRow.parentElement?.textContent).toContain('DeepSeek');
    expect(await screen.findByText('智谱')).toBeInTheDocument();
  });

  it('shows the real context window next to each model', async () => {
    renderWithIntl(
      <SwitchModelModal
        sessionId={null}
        onClose={vi.fn()}
        setView={vi.fn()}
        initialProvider="account"
      />
    );

    const modelRow = await screen.findByText('deepseek-v4.1-flash');
    await waitFor(() => expect(modelRow.parentElement?.textContent).toContain('1M'));
    const secondRow = await screen.findByText('glm-5.3-flash');
    expect(secondRow.parentElement?.textContent).toContain('200k');
  });
});
