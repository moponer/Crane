import type { IntlShape } from 'react-intl';
import { defineMessages } from './index';

const extensionNameMessages = defineMessages({
  developer: { id: 'extensionName.developer', defaultMessage: 'Developer' },
  computerController: {
    id: 'extensionName.computerController',
    defaultMessage: 'Computer Controller',
  },
  codeMode: { id: 'extensionName.codeMode', defaultMessage: 'Code Mode' },
  todo: { id: 'extensionName.todo', defaultMessage: 'Todo' },
  analyze: { id: 'extensionName.analyze', defaultMessage: 'Analyze' },
  extensionManager: {
    id: 'extensionName.extensionManager',
    defaultMessage: 'Extension Manager',
  },
  chatRecall: { id: 'extensionName.chatRecall', defaultMessage: 'Chat Recall' },
  scheduler: { id: 'extensionName.scheduler', defaultMessage: 'Scheduler' },
  summarize: { id: 'extensionName.summarize', defaultMessage: 'Summarize' },
  apps: { id: 'extensionName.apps', defaultMessage: 'Apps' },
  summon: { id: 'extensionName.summon', defaultMessage: 'Summon' },
  topOfMind: { id: 'extensionName.topOfMind', defaultMessage: 'Top Of Mind' },
  autoVisualiser: {
    id: 'extensionName.autoVisualiser',
    defaultMessage: 'Auto Visualiser',
  },
  memory: { id: 'extensionName.memory', defaultMessage: 'Memory' },
  tutorial: { id: 'extensionName.tutorial', defaultMessage: 'Tutorial' },
  notifications: { id: 'extensionName.notifications', defaultMessage: 'Notifications' },
});

// Normalized (lowercase, separators removed) names and aliases → message key.
const NAME_TO_MESSAGE_KEY: Record<string, keyof typeof extensionNameMessages> = {
  developer: 'developer',
  computercontroller: 'computerController',
  codemode: 'codeMode',
  codeexecution: 'codeMode',
  todo: 'todo',
  analyze: 'analyze',
  extensionmanager: 'extensionManager',
  chatrecall: 'chatRecall',
  scheduler: 'scheduler',
  summarize: 'summarize',
  apps: 'apps',
  summon: 'summon',
  tom: 'topOfMind',
  topofmind: 'topOfMind',
  autovisualiser: 'autoVisualiser',
  autovisualizer: 'autoVisualiser',
  memory: 'memory',
  tutorial: 'tutorial',
  cranenotify: 'notifications',
  notifications: 'notifications',
};

export function normalizeExtensionDisplayName(name: string): string {
  return name.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

/**
 * Localized display name for the extensions Crane ships with. Returns null for
 * third-party extensions so the caller can fall back to its own formatting.
 */
export function getLocalizedExtensionName(
  intl: IntlShape,
  extension: { name?: string | null; display_name?: string | null }
): string | null {
  for (const candidate of [extension.name, extension.display_name]) {
    if (!candidate) continue;
    const key = NAME_TO_MESSAGE_KEY[normalizeExtensionDisplayName(candidate)];
    if (key) return intl.formatMessage(extensionNameMessages[key]);
  }
  return null;
}
