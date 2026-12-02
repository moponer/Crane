import { View, ViewOptions } from '../../utils/navigationUtils';
import ExtensionsSection from '../settings/extensions/ExtensionsSection';
import type { ExtensionConfig } from '../../types/extensions';
import { FeaturePage } from '../ui/feature-page';
import { Button } from '../ui/button';
import { Plus } from 'lucide-react';
import { GPSIcon } from '../ui/icons';
import { useState, useEffect, useRef } from 'react';
import kebabCase from 'lodash/kebabCase';
import ExtensionModal from '../settings/extensions/modal/ExtensionModal';
import {
  getDefaultFormData,
  ExtensionFormData,
  createExtensionConfig,
} from '../settings/extensions/utils';
import { activateExtensionDefault } from '../settings/extensions';
import { useConfig } from '../ConfigContext';
import { SearchView } from '../conversation/SearchView';
import { getSearchShortcutText } from '../../utils/keyboardShortcuts';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  heading: {
    id: 'extensionsView.heading',
    defaultMessage: 'Extensions',
  },
  description: {
    id: 'extensionsView.description',
    defaultMessage: 'Extensions add MCP tools and prompts to chats. {searchShortcut} to search.',
  },
  addCustomExtension: {
    id: 'extensionsView.addCustomExtension',
    defaultMessage: 'Add custom extension',
  },
  browseExtensions: {
    id: 'extensionsView.browseExtensions',
    defaultMessage: 'Browse extensions',
  },
  searchPlaceholder: {
    id: 'extensionsView.searchPlaceholder',
    defaultMessage: 'Search extensions...',
  },
  addExtension: {
    id: 'extensionsView.addExtension',
    defaultMessage: 'Add Extension',
  },
});

export type ExtensionsViewOptions = {
  deepLinkConfig?: ExtensionConfig;
  showEnvVars?: boolean;
};

/** Transient focus ring on a card the user was navigated to; tokens only, no inline styles. */
const HIGHLIGHT_CLASSES = ['ring-2', 'ring-ring-info/40'];

export default function ExtensionsView({
  viewOptions,
}: {
  onClose: () => void;
  setView: (view: View, viewOptions?: ViewOptions) => void;
  viewOptions: ExtensionsViewOptions;
}) {
  const intl = useIntl();
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [searchTerm, setSearchTerm] = useState('');
  const { addExtension } = useConfig();
  const scrollRef = useRef<HTMLDivElement>(null);

  // The find-in-page highlighter positions its overlay against the element marked
  // `data-search-scroll-area`; FeaturePage owns that scroller, so tag it here.
  useEffect(() => {
    scrollRef.current?.setAttribute('data-search-scroll-area', '');
  }, []);

  // Only trigger refresh when deep link config changes AND we don't need to show env vars
  useEffect(() => {
    if (viewOptions.deepLinkConfig && !viewOptions.showEnvVars) {
      setRefreshKey((prevKey) => prevKey + 1);
    }
  }, [viewOptions.deepLinkConfig, viewOptions.showEnvVars]);

  const scrollToExtension = (extensionName: string) => {
    setTimeout(() => {
      const element = document.getElementById(`extension-${kebabCase(extensionName)}`);
      if (!element) return;
      element.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
      element.classList.add(...HIGHLIGHT_CLASSES);
      setTimeout(() => element.classList.remove(...HIGHLIGHT_CLASSES), 2000);
    }, 200);
  };

  // Scroll to extension whenever extensionId is provided (after refresh)
  useEffect(() => {
    if (viewOptions.deepLinkConfig?.name && refreshKey > 0) {
      scrollToExtension(viewOptions.deepLinkConfig?.name);
    }
  }, [viewOptions.deepLinkConfig?.name, refreshKey]);

  const handleModalClose = () => {
    setIsAddModalOpen(false);
  };

  const handleAddExtension = async (formData: ExtensionFormData) => {
    // Close the modal immediately
    handleModalClose();

    const extensionConfig = createExtensionConfig(formData);

    try {
      await activateExtensionDefault({
        addToConfig: addExtension,
        extensionConfig: extensionConfig,
      });
      // Trigger a refresh of the extensions list
      setRefreshKey((prevKey) => prevKey + 1);
    } catch (error) {
      console.error('Failed to activate extension:', error);
      setRefreshKey((prevKey) => prevKey + 1);
    }
  };

  return (
    <FeaturePage
      title={intl.formatMessage(i18n.heading)}
      description={intl.formatMessage(i18n.description, {
        searchShortcut: getSearchShortcutText(),
      })}
      actions={
        <>
          <Button
            variant="outline"
            onClick={() => window.open('https://github.com/moponer/Crane/blob/main/README.md', '_blank')}
          >
            <GPSIcon size={12} />
            {intl.formatMessage(i18n.browseExtensions)}
          </Button>
          <Button onClick={() => setIsAddModalOpen(true)}>
            <Plus className="size-4" />
            {intl.formatMessage(i18n.addCustomExtension)}
          </Button>
        </>
      }
      scrollRef={scrollRef}
    >
      <SearchView
        onSearch={(term) => setSearchTerm(term)}
        placeholder={intl.formatMessage(i18n.searchPlaceholder)}
      >
        <ExtensionsSection
          key={refreshKey}
          deepLinkConfig={viewOptions.deepLinkConfig}
          showEnvVars={viewOptions.showEnvVars}
          hideButtons={true}
          searchTerm={searchTerm}
          onModalClose={(extensionName: string) => {
            scrollToExtension(extensionName);
          }}
        />
      </SearchView>

      {/* Modal for adding a new extension */}
      {isAddModalOpen && (
        <ExtensionModal
          title={intl.formatMessage(i18n.addCustomExtension)}
          initialData={getDefaultFormData()}
          onClose={handleModalClose}
          onSubmit={handleAddExtension}
          submitLabel={intl.formatMessage(i18n.addExtension)}
          modalType={'add'}
        />
      )}
    </FeaturePage>
  );
}
