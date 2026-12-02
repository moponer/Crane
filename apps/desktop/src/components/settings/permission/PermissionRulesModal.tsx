import React, { useCallback, useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../ui/dialog';
import { FixedExtensionEntry, useConfig } from '../../ConfigContext';
import { ChevronRight } from 'lucide-react';
import PermissionModal from './PermissionModal';
import { getLocalizedBuiltinDescription } from '../extensions/subcomponents/ExtensionList';
import { Button } from '../../ui/button';
import { defineMessages, useIntl } from '../../../i18n';

const i18n = defineMessages({
  title: {
    id: 'permissionRulesModal.title',
    defaultMessage: 'Permission Rules',
  },
  description: {
    id: 'permissionRulesModal.description',
    defaultMessage:
      'Configure tool permissions for extensions to control how they interact with your system.',
  },
  extensionRules: {
    id: 'permissionRulesModal.extensionRules',
    defaultMessage: 'Extension rules',
  },
  loadError: {
    id: 'permissionRulesModal.loadError',
    defaultMessage: 'Failed to load extensions.',
  },
  retry: {
    id: 'permissionRulesModal.retry',
    defaultMessage: 'Retry',
  },
});

function RuleItem({ title, description }: { title: string; description: string }) {
  const [isModalOpen, setIsModalOpen] = useState(false);

  const handleModalClose = () => {
    setIsModalOpen(false);
  };

  return (
    <>
      <Button
        className="flex items-center text-left gap-2 w-full justify-between"
        onClick={() => setIsModalOpen(true)}
        variant="secondary"
        size="lg"
      >
        <span>
          <span className="block font-semibold text-text-primary">{title}</span>
          <span className="block text-xs text-text-secondary mt-1">{description}</span>
        </span>
        <ChevronRight className="w-4 h-4 text-text-secondary" />
      </Button>
      {isModalOpen && <PermissionModal onClose={handleModalClose} extensionName={title} />}
    </>
  );
}

function RulesSection({ title, rules }: { title: string; rules: React.ReactNode }) {
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-medium text-text-primary">{title}</h2>
      {rules}
    </div>
  );
}

interface PermissionRulesModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function PermissionRulesModal({ isOpen, onClose }: PermissionRulesModalProps) {
  const intl = useIntl();
  const { getExtensions } = useConfig();
  const [extensions, setExtensions] = useState<FixedExtensionEntry[]>([]);
  const [loadError, setLoadError] = useState(false);

  const fetchExtensions = useCallback(async () => {
    try {
      const extensionsList = await getExtensions(true); // Force refresh
      // Filter out disabled extensions
      const enabledExtensions = extensionsList.filter((extension) => extension.enabled);
      enabledExtensions.push({
        name: 'platform',
        type: 'builtin',
        description: 'platform',
        enabled: true,
      });
      // Sort extensions by name to maintain consistent order
      const sortedExtensions = [...enabledExtensions].sort((a, b) => {
        // First sort by builtin
        if (a.type === 'builtin' && b.type !== 'builtin') return -1;
        if (a.type !== 'builtin' && b.type === 'builtin') return 1;

        // Then sort by bundled (handle null/undefined cases)
        const aBundled = 'bundled' in a && a.bundled === true;
        const bBundled = 'bundled' in b && b.bundled === true;
        if (aBundled && !bBundled) return -1;
        if (!aBundled && bBundled) return 1;

        // Finally sort alphabetically within each group
        return a.name.localeCompare(b.name);
      });
      setExtensions(sortedExtensions);
      setLoadError(false);
    } catch (error) {
      console.error('Failed to load extensions for permission rules:', error);
      setLoadError(true);
    }
  }, [getExtensions]);

  useEffect(() => {
    if (isOpen) {
      void fetchExtensions();
    }
  }, [isOpen, fetchExtensions]);

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[800px] max-h-[80vh] p-0 flex flex-col overflow-hidden">
        <DialogHeader className="px-8 pt-6 pb-4 flex-shrink-0">
          <div className="flex items-center gap-4">
            <div className="rounded-full bg-background-inverse w-16 h-16 flex items-center justify-center">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="24"
                height="24"
                viewBox="0 0 24 24"
                className="stroke-text-inverse fill-background-inverse"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4" />
                <path d="m21 2-9.6 9.6" />
                <circle cx="7.5" cy="15.5" r="5.5" />
              </svg>
            </div>
            <div>
              <DialogTitle className="text-3xl font-medium text-text-primary">
                {intl.formatMessage(i18n.title)}
              </DialogTitle>
              <p className="text-text-secondary">
                {intl.formatMessage(i18n.description)}
              </p>
            </div>
          </div>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-8 pb-8 min-h-0">
          <div className="space-y-4">
            {loadError && (
              <div className="flex items-center gap-3">
                <p className="text-sm text-text-secondary">
                  {intl.formatMessage(i18n.loadError)}
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void fetchExtensions()}
                >
                  {intl.formatMessage(i18n.retry)}
                </Button>
              </div>
            )}
            {/* Extension Rules Section */}
            <RulesSection
              title={intl.formatMessage(i18n.extensionRules)}
              rules={
                <div className="space-y-2">
                  {extensions.map((extension) => (
                    <RuleItem
                      key={extension.name}
                      title={extension.name}
                      description={
                        'description' in extension
                          ? getLocalizedBuiltinDescription(
                              extension.name,
                              extension.description || '',
                              intl
                            )
                          : ''
                      }
                    />
                  ))}
                </div>
              }
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
