import { defineMessages, useIntl } from '../i18n';

const i18n = defineMessages({
  prompts: {
    id: 'slashCommandDescription.prompts',
    defaultMessage: 'List available prompts, optionally filtered by extension',
  },
  prompt: {
    id: 'slashCommandDescription.prompt',
    defaultMessage: 'Execute a prompt or show its info with --info',
  },
  compact: {
    id: 'slashCommandDescription.compact',
    defaultMessage: 'Compact the conversation history',
  },
  clear: {
    id: 'slashCommandDescription.clear',
    defaultMessage: 'Clear the conversation history',
  },
  skills: {
    id: 'slashCommandDescription.skills',
    defaultMessage: 'List installed skills and other available sources',
  },
  doctor: {
    id: 'slashCommandDescription.doctor',
    defaultMessage: 'Check that your Goose setup is working',
  },
  goal: {
    id: 'slashCommandDescription.goal',
    defaultMessage: 'Set a goal the agent must satisfy before finishing, or clear with /goal off',
  },
  grind: {
    id: 'slashCommandDescription.grind',
    defaultMessage:
      'Set a goal the agent pursues relentlessly until max_turns, or clear with /grind off',
  },
  status: {
    id: 'slashCommandDescription.status',
    defaultMessage: 'Show session status: session ID, model, provider, mode, and token usage',
  },
});

const BUILTIN_COMMAND_DESCRIPTIONS: Record<
  string,
  (typeof i18n)[keyof typeof i18n]
> = {
  prompts: i18n.prompts,
  prompt: i18n.prompt,
  compact: i18n.compact,
  clear: i18n.clear,
  skills: i18n.skills,
  doctor: i18n.doctor,
  goal: i18n.goal,
  grind: i18n.grind,
  status: i18n.status,
};

export function formatBuiltinCommandDescription(
  name: string,
  fallback: string,
  intl: ReturnType<typeof useIntl>
): string {
  const descriptor = BUILTIN_COMMAND_DESCRIPTIONS[name];
  return descriptor ? intl.formatMessage(descriptor) : fallback;
}
