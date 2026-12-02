import { defineMessages, useIntl } from '../i18n';

const i18n = defineMessages({
  atomicChat: {
    id: 'providerDescription.atomicChat',
    defaultMessage: 'Run local models through Atomic Chat’s OpenAI-compatible server.',
  },
  claudeCode: {
    id: 'providerDescription.claudeCode',
    defaultMessage:
      'Requires the claude CLI. Does not support MCP; use claude-acp if you need extensions.',
  },
  cursorAgent: {
    id: 'providerDescription.cursorAgent',
    defaultMessage: 'Call models through the cursor-agent CLI.',
  },
  geminiCli: {
    id: 'providerDescription.geminiCli',
    defaultMessage:
      'Requires the gemini CLI. Prefer the Google or Vertex AI provider when possible.',
  },
  google: {
    id: 'providerDescription.google',
    defaultMessage: 'Gemini models from Google AI.',
  },
  lemonade: {
    id: 'providerDescription.lemonade',
    defaultMessage: 'Run local models with the Lemonade server.',
  },
  llamaSwap: {
    id: 'providerDescription.llamaSwap',
    defaultMessage:
      'Local proxy that hot-swaps llama.cpp and other inference backends behind an OpenAI-compatible API.',
  },
  llmman: {
    id: 'providerDescription.llmman',
    defaultMessage:
      'Pull and run local models as OCI artifacts from any container registry with llmman.',
  },
  lmStudio: {
    id: 'providerDescription.lmStudio',
    defaultMessage: 'Run local models with LM Studio.',
  },
  opencodeGo: {
    id: 'providerDescription.opencodeGo',
    defaultMessage: 'OpenCode Go models through an OpenAI-compatible API.',
  },
  opencodeZen: {
    id: 'providerDescription.opencodeZen',
    defaultMessage: 'Curated, benchmarked models through the OpenCode Zen gateway.',
  },
  ollamaCloud: {
    id: 'providerDescription.ollamaCloud',
    defaultMessage: 'Access hosted models on ollama.com through an OpenAI-compatible API.',
  },
  deepseek: {
    id: 'providerDescription.deepseek',
    defaultMessage: 'DeepSeek chat and reasoning models.',
  },
  groq: {
    id: 'providerDescription.groq',
    defaultMessage: 'Fast inference on Groq hardware.',
  },
  mistral: {
    id: 'providerDescription.mistral',
    defaultMessage: 'Frontier models from Mistral AI.',
  },
  genericCompatible: {
    id: 'providerDescription.genericCompatible',
    defaultMessage: 'A model service available through an OpenAI-compatible API.',
  },
  genericAcp: {
    id: 'providerDescription.genericAcp',
    defaultMessage: 'A local or subscription-backed model service connected through ACP.',
  },
});

const PROVIDER_DESCRIPTION_MESSAGES: Record<string, (typeof i18n)[keyof typeof i18n]> = {
  atomic_chat: i18n.atomicChat,
  'claude-code': i18n.claudeCode,
  'cursor-agent': i18n.cursorAgent,
  'gemini-cli': i18n.geminiCli,
  google: i18n.google,
  lemonade: i18n.lemonade,
  llama_swap: i18n.llamaSwap,
  llmman: i18n.llmman,
  lmstudio: i18n.lmStudio,
  opencode_go: i18n.opencodeGo,
  opencode_zen: i18n.opencodeZen,
  ollama_cloud: i18n.ollamaCloud,
  deepseek: i18n.deepseek,
  groq: i18n.groq,
  mistral: i18n.mistral,
};

/** 供应商描述来自引擎，这里把常见内置供应商译成当前界面语言。 */
export function formatProviderDescription(
  provider: { name: string; metadata: { description: string }; uses_acp?: boolean },
  intl: ReturnType<typeof useIntl>
): string {
  const descriptor = PROVIDER_DESCRIPTION_MESSAGES[provider.name];
  if (descriptor) return intl.formatMessage(descriptor);
  if (intl.locale.toLowerCase().startsWith('zh')) {
    return intl.formatMessage(
      provider.uses_acp ? i18n.genericAcp : i18n.genericCompatible
    );
  }
  return provider.metadata.description;
}
