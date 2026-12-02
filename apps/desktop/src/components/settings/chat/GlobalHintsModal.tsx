import { useEffect, useState } from 'react';
import { Button } from '../../ui/button';
import { Check, FileText, Globe } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog';
import { errorMessage } from '../../../utils/conversionUtils';
import type { GlobalHintsFile } from '../../../globalHintsFileAccess';
import { defineMessages, useIntl } from '../../../i18n';

const i18n = defineMessages({
  dialogTitle: {
    id: 'globalHintsModal.dialogTitle',
    defaultMessage: 'Edit Global Instructions',
  },
  dialogDescription: {
    id: 'globalHintsModal.dialogDescription',
    defaultMessage: 'These instructions apply to every project and session.',
  },
  hintsLabel: {
    id: 'globalHintsModal.hintsLabel',
    defaultMessage: 'Global Hints (.cranehints)',
  },
  agentsLabel: {
    id: 'globalHintsModal.agentsLabel',
    defaultMessage: 'AGENTS.md',
  },
  helpText: {
    id: 'globalHintsModal.helpText',
    defaultMessage:
      'Changes take effect in new sessions. Global hints are read before project instructions.',
  },
  confirmSwitchFile: {
    id: 'globalHintsModal.confirmSwitchFile',
    defaultMessage: 'You have unsaved changes. Switch anyway?',
  },
  errorReading: {
    id: 'globalHintsModal.errorReading',
    defaultMessage: 'Error reading {filePath}: {error}',
  },
  fileFound: {
    id: 'globalHintsModal.fileFound',
    defaultMessage: 'File found at: {filePath}',
  },
  fileCreating: {
    id: 'globalHintsModal.fileCreating',
    defaultMessage: 'A new file will be created at: {filePath}',
  },
  placeholderHints: {
    id: 'globalHintsModal.placeholderHints',
    defaultMessage: 'Enter global hints here…',
  },
  placeholderAgents: {
    id: 'globalHintsModal.placeholderAgents',
    defaultMessage: 'Enter AGENTS.md content here…',
  },
  savedSuccessfully: {
    id: 'globalHintsModal.savedSuccessfully',
    defaultMessage: 'Saved successfully',
  },
  close: {
    id: 'globalHintsModal.close',
    defaultMessage: 'Close',
  },
  saving: {
    id: 'globalHintsModal.saving',
    defaultMessage: 'Saving…',
  },
  save: {
    id: 'globalHintsModal.save',
    defaultMessage: 'Save',
  },
  failedToAccess: {
    id: 'globalHintsModal.failedToAccess',
    defaultMessage: 'Failed to access global instructions',
  },
  failedToSave: {
    id: 'globalHintsModal.failedToSave',
    defaultMessage: 'Failed to save global instructions',
  },
  loading: {
    id: 'globalHintsModal.loading',
    defaultMessage: 'Loading…',
  },
});

interface GlobalHintsModalProps {
  initialFile: GlobalHintsFile;
  setIsGlobalHintsModalOpen: (isOpen: boolean) => void;
}

export const GlobalHintsModal = ({
  initialFile,
  setIsGlobalHintsModalOpen,
}: GlobalHintsModalProps) => {
  const intl = useIntl();
  const [file, setFile] = useState<GlobalHintsFile>(initialFile);
  const [content, setContent] = useState('');
  const [originalContent, setOriginalContent] = useState('');
  const [filePath, setFilePath] = useState('');
  const [found, setFound] = useState(false);
  const [readError, setReadError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setIsLoading(true);
      setReadError('');
      setSaveSuccess(false);
      try {
        const result = await window.electron.globalHints.read(file);
        if (cancelled) return;
        setContent(result.file);
        setOriginalContent(result.file);
        setFilePath(result.filePath);
        setFound(result.found);
        setReadError(result.error ?? '');
      } catch (error) {
        console.error('Error reading global instructions:', error);
        if (!cancelled) setReadError(intl.formatMessage(i18n.failedToAccess));
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [file, intl]);

  const handleSelectFile = (next: GlobalHintsFile) => {
    if (next === file) return;
    if (content !== originalContent && !window.confirm(intl.formatMessage(i18n.confirmSwitchFile))) {
      return;
    }
    setFile(next);
  };

  const handleSave = async () => {
    setIsSaving(true);
    setSaveSuccess(false);
    try {
      const saved = await window.electron.globalHints.write(file, content);
      if (!saved) throw new Error('Unable to save global instructions');
      setOriginalContent(content);
      setFound(true);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3000);
    } catch (error) {
      console.error('Error writing global instructions:', error);
      setReadError(intl.formatMessage(i18n.failedToSave));
    } finally {
      setIsSaving(false);
    }
  };

  const hasChanges = content !== originalContent;
  const placeholder = file === 'hints' ? i18n.placeholderHints : i18n.placeholderAgents;

  return (
    <Dialog open={true} onOpenChange={(open) => setIsGlobalHintsModalOpen(open)}>
      <DialogContent className="w-[80vw] max-w-[80vw] sm:max-w-[80vw] max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{intl.formatMessage(i18n.dialogTitle)}</DialogTitle>
          <DialogDescription>{intl.formatMessage(i18n.dialogDescription)}</DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4 pt-2 pb-4">
          <div className="flex gap-2">
            <Button
              variant={file === 'hints' ? 'secondary' : 'outline'}
              size="sm"
              aria-pressed={file === 'hints'}
              onClick={() => handleSelectFile('hints')}
            >
              <Globe className="size-4" />
              {intl.formatMessage(i18n.hintsLabel)}
            </Button>
            <Button
              variant={file === 'agents' ? 'secondary' : 'outline'}
              size="sm"
              aria-pressed={file === 'agents'}
              onClick={() => handleSelectFile('agents')}
            >
              <FileText className="size-4" />
              {intl.formatMessage(i18n.agentsLabel)}
            </Button>
          </div>

          <p className="text-sm text-text-secondary">{intl.formatMessage(i18n.helpText)}</p>

          {readError ? (
            <div className="text-sm text-text-danger" role="alert">
              {intl.formatMessage(i18n.errorReading, { filePath, error: errorMessage(new Error(readError)) })}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="text-sm font-medium">
                {isLoading
                  ? intl.formatMessage(i18n.loading)
                  : found
                    ? intl.formatMessage(i18n.fileFound, { filePath })
                    : intl.formatMessage(i18n.fileCreating, { filePath })}
              </div>
              <textarea
                value={content}
                aria-label={intl.formatMessage(file === 'hints' ? i18n.hintsLabel : i18n.agentsLabel)}
                className="w-full h-80 border rounded-md p-2 text-sm resize-none bg-background-primary text-text-primary border-border-primary focus:outline-none focus:ring-2 focus:ring-ring-info"
                onChange={(event) => setContent(event.target.value)}
                placeholder={intl.formatMessage(placeholder)}
                data-testid="global-hints-editor"
              />
            </div>
          )}
        </div>

        <DialogFooter>
          {saveSuccess && (
            <span className="text-text-success text-sm flex items-center gap-1 mr-auto" role="status" aria-live="polite">
              <Check className="w-4 h-4" />
              {intl.formatMessage(i18n.savedSuccessfully)}
            </span>
          )}
          <Button variant="outline" onClick={() => setIsGlobalHintsModalOpen(false)}>
            {intl.formatMessage(i18n.close)}
          </Button>
          <Button onClick={handleSave} disabled={isLoading || isSaving || !hasChanges}>
            {isSaving ? intl.formatMessage(i18n.saving) : intl.formatMessage(i18n.save)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
