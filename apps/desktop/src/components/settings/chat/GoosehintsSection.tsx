import { useEffect, useState } from 'react';
import { Button } from '../../ui/button';
import { FolderKey } from 'lucide-react';
import { GoosehintsModal } from './GoosehintsModal';
import { defineMessages, useIntl } from '../../../i18n';
import { getEffectiveWorkingDir } from '../../../utils/workingDir';

const i18n = defineMessages({
  title: {
    id: 'goosehintsSection.title',
    defaultMessage: 'Project Hints (.cranehints)',
  },
  description: {
    id: 'goosehintsSection.description',
    defaultMessage:
      "Configure your project's .cranehints file to provide additional context to Crane",
  },
  configure: {
    id: 'goosehintsSection.configure',
    defaultMessage: 'Configure',
  },
  scope: {
    id: 'goosehintsSection.scope',
    defaultMessage: 'Applies to {directory} — the working directory of the current session.',
  },
});

export const GoosehintsSection = () => {
  const intl = useIntl();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [directory, setDirectory] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        setDirectory(await getEffectiveWorkingDir());
      } catch (error) {
        console.error(error);
      }
    })();
  }, []);

  return (
    <>
      <div className="flex items-center justify-between px-2 py-2">
        <div className="flex-1">
          <h3 className="text-text-primary">{intl.formatMessage(i18n.title)}</h3>
          <p className="text-xs text-text-secondary mt-[2px]">
            {intl.formatMessage(i18n.description)}
          </p>
          <p className="text-xs text-text-secondary mt-[2px]">
            {intl.formatMessage(i18n.scope, { directory: directory || '—' })}
          </p>
        </div>
        <Button
          onClick={() => setIsModalOpen(true)}
          variant="outline"
          size="sm"
          className="flex items-center gap-2"
        >
          <FolderKey size={16} />
          {intl.formatMessage(i18n.configure)}
        </Button>
      </div>
      {isModalOpen && (
        <GoosehintsModal directory={directory} setIsGoosehintsModalOpen={setIsModalOpen} />
      )}
    </>
  );
};
