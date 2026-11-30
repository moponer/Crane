import { useState } from 'react';
import { Button } from '../../ui/button';
import { FileText, Globe } from 'lucide-react';
import type { GlobalHintsFile } from '../../../globalHintsFileAccess';
import { GlobalHintsModal } from './GlobalHintsModal';
import { defineMessages, useIntl } from '../../../i18n';

const i18n = defineMessages({
  title: {
    id: 'globalHintsSection.title',
    defaultMessage: 'Global Instructions',
  },
  description: {
    id: 'globalHintsSection.description',
    defaultMessage: 'Instructions saved here apply to every project and session.',
  },
  configureHints: {
    id: 'globalHintsSection.configureHints',
    defaultMessage: 'Edit Global Hints',
  },
  configureAgents: {
    id: 'globalHintsSection.configureAgents',
    defaultMessage: 'Edit AGENTS.md',
  },
});

export const GlobalHintsSection = () => {
  const intl = useIntl();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [initialFile, setInitialFile] = useState<GlobalHintsFile>('hints');

  const openModal = (file: GlobalHintsFile) => {
    setInitialFile(file);
    setIsModalOpen(true);
  };

  return (
    <>
      <div className="flex flex-col gap-3 px-2 py-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex-1">
          <h3 className="text-text-primary">{intl.formatMessage(i18n.title)}</h3>
          <p className="text-xs text-text-secondary mt-[2px]">
            {intl.formatMessage(i18n.description)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => openModal('hints')}>
            <Globe size={16} />
            {intl.formatMessage(i18n.configureHints)}
          </Button>
          <Button variant="outline" size="sm" onClick={() => openModal('agents')}>
            <FileText size={16} />
            {intl.formatMessage(i18n.configureAgents)}
          </Button>
        </div>
      </div>
      {isModalOpen && (
        <GlobalHintsModal
          initialFile={initialFile}
          setIsGlobalHintsModalOpen={setIsModalOpen}
        />
      )}
    </>
  );
};
