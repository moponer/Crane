import { describe, expect, it } from 'vitest';
import type { ProviderDetails } from '../types/providers';
import { isProviderConfigured } from './providers';

function provider(overrides: Partial<ProviderDetails> = {}): ProviderDetails {
  return {
    name: 'test',
    is_configured: true,
    is_available: true,
    visible_in_setup: true,
    deprecated: false,
    uses_acp: false,
    provider_type: 'Builtin',
    metadata: {
      name: 'test',
      display_name: 'Test',
      description: '',
      default_model: '',
      model_doc_link: '',
      config_keys: [
        { name: 'TEST_HOST', required: true, secret: false, oauth_flow: false, primary: true },
      ],
      known_models: [],
    },
    ...overrides,
  };
}

describe('isProviderConfigured', () => {
  it('does not treat default-only fields as configured', () => {
    expect(isProviderConfigured(provider({ has_stored_config: false }))).toBe(false);
  });

  it('accepts providers with stored fields', () => {
    expect(isProviderConfigured(provider({ has_stored_config: true }))).toBe(true);
  });

  it('keeps providers without config fields as configured', () => {
    expect(
      isProviderConfigured(
        provider({
          metadata: { ...provider().metadata, config_keys: [] },
        })
      )
    ).toBe(true);
  });

  it('respects the engine configured flag', () => {
    expect(isProviderConfigured(provider({ is_configured: false }))).toBe(false);
  });
});
