import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import ModelsSection from './ModelsSection';
import { IntlTestWrapper } from '../../../i18n/test-utils';
import type { ProviderDetails } from '../../../types/providers';

const renderWithIntl = (ui: React.ReactElement) => render(ui, { wrapper: IntlTestWrapper });

const builtinProvider = (overrides: Partial<ProviderDetails> = {}): ProviderDetails => ({
  name: 'openai',
  provider_type: 'Builtin',
  is_configured: true,
  is_available: true,
  visible_in_setup: true,
  deprecated: false,
  uses_acp: false,
  saved_model: 'gpt-4o',
  metadata: {
    config_keys: [],
    default_model: 'gpt-4o',
    description: 'OpenAI models',
    display_name: 'OpenAI',
    known_models: [],
    model_doc_link: '',
    name: 'openai',
  },
  ...overrides,
});

const customProvider = (overrides: Partial<ProviderDetails> = {}): ProviderDetails => ({
  name: 'my-gateway',
  provider_type: 'Custom',
  is_configured: true,
  is_available: true,
  visible_in_setup: false,
  deprecated: false,
  uses_acp: false,
  saved_model: 'group/fast',
  metadata: {
    config_keys: [],
    default_model: 'group/fast',
    description: '',
    display_name: 'My Gateway',
    known_models: [{ name: 'group/fast' }, { name: 'group/smart' }],
    model_doc_link: '',
    name: 'my-gateway',
  },
  ...overrides,
});

const mockListProviders = vi.fn();

vi.mock('../../../acp/providers', () => ({
  acpListSettingsProviderDetails: () => mockListProviders(),
  acpGetCustomProvider: vi.fn(),
  acpCreateCustomProviderFromRequest: vi.fn(),
  acpUpdateCustomProviderFromRequest: vi.fn(),
  acpDeleteCustomProvider: vi.fn(),
  acpClearDefaults: vi.fn(),
}));

vi.mock('../../ModelAndProviderContext', () => ({
  useModelAndProvider: () => ({
    currentModel: 'group/fast',
    currentProvider: 'my-gateway',
    getCurrentModelDisplayName: async () => 'Fast',
    getCurrentProviderDisplayName: async () => 'My Gateway',
    getCurrentModelAndProvider: async () => ({ model: 'group/fast', provider: 'my-gateway' }),
    refreshCurrentModelAndProvider: vi.fn(),
  }),
}));

vi.mock('./subcomponents/SwitchModelModal', () => ({
  SwitchModelModal: ({ initialProvider }: { initialProvider?: string | null }) => (
    <div data-testid="switch-model-modal">{initialProvider ?? 'none'}</div>
  ),
}));

vi.mock('../providers/modal/ProviderConfigurationModal', () => ({
  default: ({ provider }: { provider: ProviderDetails }) => (
    <div data-testid="provider-config-modal">{provider.name}</div>
  ),
}));

vi.mock('../providers/modal/subcomponents/forms/CustomProviderForm', () => ({
  default: () => <div data-testid="custom-provider-form" />,
}));

vi.mock('../reset_provider/ResetProviderSection', () => ({
  default: () => <div data-testid="reset-provider-section" />,
}));

describe('ModelsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListProviders.mockResolvedValue([
      builtinProvider(),
      builtinProvider({
        name: 'anthropic',
        is_configured: false,
        saved_model: null,
        metadata: { ...builtinProvider().metadata, display_name: 'Anthropic' },
      }),
      customProvider(),
    ]);
  });

  it('shows the current model and lists custom providers first', async () => {
    renderWithIntl(<ModelsSection setView={vi.fn()} />);

    expect(await screen.findByText('Fast')).toBeInTheDocument();
    expect(await screen.findByText('Custom providers')).toBeInTheDocument();
    expect(screen.getByTestId('provider-row-my-gateway')).toBeInTheDocument();
    expect(screen.getByTestId('provider-row-openai')).toBeInTheDocument();
    expect(screen.getByText('Built-in providers')).toBeInTheDocument();
  });

  it('opens the model picker for a configured provider instead of a config dialog', async () => {
    renderWithIntl(<ModelsSection setView={vi.fn()} />);

    const row = await screen.findByTestId('provider-row-openai');
    fireEvent.click(within(row).getByRole('button', { name: /use/i }));

    expect(screen.getByTestId('switch-model-modal')).toHaveTextContent('openai');
  });

  it('sends unconfigured providers straight to configuration', async () => {
    renderWithIntl(<ModelsSection setView={vi.fn()} />);

    const row = await screen.findByTestId('provider-row-anthropic');
    fireEvent.click(within(row).getByRole('button', { name: /configure/i }));

    expect(screen.getByTestId('provider-config-modal')).toHaveTextContent('anthropic');
  });

  it('offers the custom provider entry when none exist yet', async () => {
    mockListProviders.mockResolvedValue([builtinProvider()]);
    renderWithIntl(<ModelsSection setView={vi.fn()} />);

    expect(await screen.findByTestId('custom-provider-empty-state')).toBeInTheDocument();
    expect(screen.queryByTestId('provider-row-my-gateway')).not.toBeInTheDocument();
  });

  it('opens the custom provider form from the empty state', async () => {
    mockListProviders.mockResolvedValue([builtinProvider()]);
    renderWithIntl(<ModelsSection setView={vi.fn()} />);

    const emptyState = await screen.findByTestId('custom-provider-empty-state');
    fireEvent.click(within(emptyState).getByRole('button'));

    expect(screen.getByTestId('custom-provider-form')).toBeInTheDocument();
  });
});
