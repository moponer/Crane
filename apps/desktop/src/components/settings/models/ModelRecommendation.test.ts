import { describe, expect, it } from 'vitest';

import type { ProviderDetails } from '../../../types/providers';
import { classifyModelSource } from './ModelRecommendation';

function provider(overrides: Partial<ProviderDetails>): ProviderDetails {
  return {
    is_configured: true,
    is_available: true,
    visible_in_setup: true,
    deprecated: false,
    name: 'unknown',
    provider_type: 'Builtin',
    uses_acp: false,
    metadata: {
      name: 'unknown',
      display_name: 'Unknown',
      description: '',
      default_model: '',
      model_doc_link: '',
      config_keys: [],
      known_models: [],
    },
    ...overrides,
  };
}

describe('classifyModelSource', () => {
  it('labels the Crane account provider as account', () => {
    expect(
      classifyModelSource(
        provider({
          name: 'custom_crane',
          provider_type: 'Custom',
          metadata: {
            ...provider({}).metadata,
            display_name: 'Crane 账号',
          },
        })
      )
    ).toBe('account');
  });

  it('labels local, custom and builtin providers separately', () => {
    expect(classifyModelSource(provider({ name: 'local' }))).toBe('local');
    expect(
      classifyModelSource(
        provider({
          name: 'magpie',
          provider_type: 'Custom',
          metadata: { ...provider({}).metadata, display_name: 'Magpie 本地网关' },
        })
      )
    ).toBe('local');
    expect(
      classifyModelSource(provider({ name: 'my-gateway', provider_type: 'Custom' }))
    ).toBe('custom');
    expect(classifyModelSource(provider({ name: 'openai', provider_type: 'Builtin' }))).toBe(
      'builtin'
    );
  });
});
