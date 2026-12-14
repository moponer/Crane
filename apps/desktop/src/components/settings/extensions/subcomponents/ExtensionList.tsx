import ExtensionItem from './ExtensionItem';
import builtInExtensionsData from '../../../../bundled-extensions.json';
import type { ExtensionConfig } from '../../../../types/extensions';
import { FixedExtensionEntry } from '../../../ConfigContext';
import { combineCmdAndArgs } from '../utils';
import { CardGrid } from '../../../ui/list-row';
import { EmptyState } from '../../../ui/state';
import { defineMessages, useIntl } from '../../../../i18n';
import type { IntlShape } from 'react-intl';
import { getLocalizedExtensionName } from '../../../../i18n/extensionNames';

const i18n = defineMessages({
  defaultExtensions: {
    id: 'extensionList.defaultExtensions',
    defaultMessage: 'Default Extensions ({count})',
  },
  availableExtensions: {
    id: 'extensionList.availableExtensions',
    defaultMessage: 'Available Extensions ({count})',
  },
  noExtensions: {
    id: 'extensionList.noExtensions',
    defaultMessage: 'No extensions available',
  },
  builtInExtension: {
    id: 'extensionList.builtInExtension',
    defaultMessage: 'Built-in extension',
  },
});

// 内置 / platform 扩展的本地化描述。key 是 normalizeExtensionName(name)，
// 即小写去空格（"Extension Manager" → "extensionmanager"）。未命中时回退
// 引擎或 bundled-extensions.json 里的原文（英文）。
const builtinDescriptionMessages = defineMessages({
  analyze: {
    id: 'extensionList.builtinDescription.analyze',
    defaultMessage: 'Analyze code structure with tree-sitter: directory overviews, file details, symbol call graphs',
  },
  apps: {
    id: 'extensionList.builtinDescription.apps',
    defaultMessage: 'Create and manage custom Crane apps through chat. Apps are HTML/CSS/JavaScript and run in sandboxed windows.',
  },
  chatrecall: {
    id: 'extensionList.builtinDescription.chatrecall',
    defaultMessage: 'Search past conversations to recall earlier work.',
  },
  codeexecution: {
    id: 'extensionList.builtinDescription.code_execution',
    defaultMessage: 'Crane makes extension calls through code execution, saving tokens',
  },
  computercontroller: {
    id: 'extensionList.builtinDescription.computercontroller',
    defaultMessage: 'General computer control tools that don’t require you to be a developer or engineer.',
  },
  autovisualiser: {
    id: 'extensionList.builtinDescription.autovisualiser',
    defaultMessage: 'Automatically see your data with this UI generation extension.',
  },
  developer: {
    id: 'extensionList.builtinDescription.developer',
    defaultMessage: 'Write and edit files, and execute shell commands',
  },
  extensionmanager: {
    id: 'extensionList.builtinDescription.extensionmanager',
    defaultMessage: 'Enable extension management tools for discovering, enabling, and disabling extensions',
  },
  memory: {
    id: 'extensionList.builtinDescription.memory',
    defaultMessage: 'Teach Crane your preferences as you go.',
  },
  scheduler: {
    id: 'extensionList.builtinDescription.scheduler',
    defaultMessage: 'Create and manage scheduled recipe execution',
  },
  summon: {
    id: 'extensionList.builtinDescription.summon',
    defaultMessage: 'Load knowledge and delegate tasks to subagents',
  },
  summarize: {
    id: 'extensionList.builtinDescription.summarize',
    defaultMessage: 'Load files/directories and get an LLM summary in a single call',
  },
  todo: {
    id: 'extensionList.builtinDescription.todo',
    defaultMessage: 'Enable a todo list for Crane so it can keep track of what it is doing',
  },
  tom: {
    id: 'extensionList.builtinDescription.tom',
    defaultMessage: 'Inject custom context into every turn via GOOSE_MOIM_MESSAGE_TEXT and GOOSE_MOIM_MESSAGE_FILE environment variables',
  },
  tutorial: {
    id: 'extensionList.builtinDescription.tutorial',
    defaultMessage: 'Access interactive tutorials and guides',
  },
});

interface ExtensionListProps {
  extensions: FixedExtensionEntry[];
  onToggle: (extension: FixedExtensionEntry) => Promise<boolean | void> | void;
  onConfigure: (extension: FixedExtensionEntry) => void;
  isStatic?: boolean;
  disableConfiguration?: boolean;
  searchTerm: string;
}

export default function ExtensionList({
  extensions,
  onToggle,
  onConfigure,
  isStatic,
  disableConfiguration: _disableConfiguration,
  searchTerm,
}: ExtensionListProps) {
  const intl = useIntl();

  const matchesSearch = (extension: FixedExtensionEntry): boolean => {
    if (!searchTerm) return true;

    const searchLower = searchTerm.toLowerCase();
    const title = getFriendlyTitle(extension, intl).toLowerCase();
    const name = extension.name.toLowerCase();
    const subtitle = getSubtitle(extension, intl);
    const description = subtitle.description?.toLowerCase() || '';

    return (
      title.includes(searchLower) || name.includes(searchLower) || description.includes(searchLower)
    );
  };

  // Separate enabled and disabled extensions, then filter by search term
  const enabledExtensions = extensions.filter((ext) => ext.enabled && matchesSearch(ext));
  const disabledExtensions = extensions.filter((ext) => !ext.enabled && matchesSearch(ext));

  // Sort each group alphabetically by their friendly title
  const sortedEnabledExtensions = [...enabledExtensions].sort((a, b) =>
    getFriendlyTitle(a, intl).localeCompare(getFriendlyTitle(b, intl), intl.locale)
  );
  const sortedDisabledExtensions = [...disabledExtensions].sort((a, b) =>
    getFriendlyTitle(a, intl).localeCompare(getFriendlyTitle(b, intl), intl.locale)
  );

  return (
    <div className="space-y-8">
      {sortedEnabledExtensions.length > 0 && (
        <div>
          <h2 className="text-lg font-medium text-text-primary mb-4 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-background-success" />
            {intl.formatMessage(i18n.defaultExtensions, { count: sortedEnabledExtensions.length })}
          </h2>
          <CardGrid>
            {sortedEnabledExtensions.map((extension) => (
              <ExtensionItem
                key={extension.name}
                extension={extension}
                onToggle={onToggle}
                onConfigure={onConfigure}
                isStatic={isStatic}
              />
            ))}
          </CardGrid>
        </div>
      )}

      {sortedDisabledExtensions.length > 0 && (
        <div>
          <h2 className="text-lg font-medium text-text-secondary mb-4 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-background-disabled" />
            {intl.formatMessage(i18n.availableExtensions, {
              count: sortedDisabledExtensions.length,
            })}
          </h2>
          <CardGrid>
            {sortedDisabledExtensions.map((extension) => (
              <ExtensionItem
                key={extension.name}
                extension={extension}
                onToggle={onToggle}
                onConfigure={onConfigure}
                isStatic={isStatic}
              />
            ))}
          </CardGrid>
        </div>
      )}

      {extensions.length === 0 && <EmptyState title={intl.formatMessage(i18n.noExtensions)} />}
    </div>
  );
}

// Helper functions
export function formatExtensionName(name: string): string {
  return name
    .split(/[-_]/) // Split on hyphens and underscores
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function getFriendlyTitle(
  extension: FixedExtensionEntry,
  intl?: IntlShape
): string {
  const localized = intl ? getLocalizedExtensionName(intl, extension) : null;
  if (localized) return localized;
  const name =
    ((extension.type === 'builtin' || extension.type === 'platform') && extension.display_name) ||
    extension.name;
  return formatExtensionName(name);
}

function normalizeExtensionName(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, '');
}

/** Localized description for known bundled extensions; falls back to the stored text. */
export function getLocalizedBuiltinDescription(
  name: string,
  fallback: string,
  intl: ReturnType<typeof useIntl>
): string {
  const normalized = normalizeExtensionName(name);
  const descriptor = Object.prototype.hasOwnProperty.call(builtinDescriptionMessages, normalized)
    ? builtinDescriptionMessages[normalized as keyof typeof builtinDescriptionMessages]
    : undefined;
  return descriptor ? intl.formatMessage(descriptor) : fallback;
}

export function getSubtitle(
  config: ExtensionConfig,
  intl?: ReturnType<typeof useIntl>
) {
  switch (config.type) {
    case 'builtin': {
      const extensionData = builtInExtensionsData.find(
        (ext) => normalizeExtensionName(ext.name) === normalizeExtensionName(config.name)
      );
      const fallback = extensionData?.description || config.description || 'Built-in extension';
      return {
        description: intl
          ? getLocalizedBuiltinDescription(config.name, fallback, intl)
          : fallback,
        command: null,
      };
    }
    case 'streamable_http': {
      return {
        description: config.description ? `HTTP: ${config.description}` : 'HTTP extension',
        command: config.uri || null,
      };
    }

    default: {
      // platform 扩展（Analyze / Apps / Developer 等）的描述来自引擎的英文原文，
      // 同样尝试内置映射本地化；未命中则原样显示。
      const raw = config.description || null;
      return {
        description:
          raw && intl ? getLocalizedBuiltinDescription(config.name, raw, intl) : raw,
        command: 'cmd' in config ? combineCmdAndArgs(config.cmd, config.args ?? []) : null,
      };
    }
  }
}
