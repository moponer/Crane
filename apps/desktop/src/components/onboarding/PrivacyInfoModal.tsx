import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { defineMessages, useIntl } from '../../i18n';

const i18n = defineMessages({
  title: {
    id: 'privacyInfoModal.title',
    defaultMessage: 'Privacy details',
  },
  description: {
    id: 'privacyInfoModal.description',
    defaultMessage:
      'Crane does not upload any data. Your conversations, files, and settings stay on this device and are never sent to a server.',
  },
  whatWeCollect: {
    id: 'privacyInfoModal.whatWeCollect',
    defaultMessage: 'What we collect:',
  },
  collectOs: {
    id: 'privacyInfoModal.collectOs',
    defaultMessage: 'Operating system, version, and architecture',
  },
  collectVersion: {
    id: 'privacyInfoModal.collectVersion',
    defaultMessage: 'Crane version and install method',
  },
  collectProvider: {
    id: 'privacyInfoModal.collectProvider',
    defaultMessage: 'Provider and model used',
  },
  collectExtensions: {
    id: 'privacyInfoModal.collectExtensions',
    defaultMessage: 'Extensions and tool usage counts (names only)',
  },
  collectSession: {
    id: 'privacyInfoModal.collectSession',
    defaultMessage: 'Session metrics (duration, interaction count, token usage)',
  },
  collectErrors: {
    id: 'privacyInfoModal.collectErrors',
    defaultMessage: 'Error types (e.g., "rate_limit", "auth" - no details)',
  },
  neverCollect: {
    id: 'privacyInfoModal.neverCollect',
    defaultMessage: 'We never collect your conversations, code, tool arguments, error messages, or any personal data. You can change this setting anytime in Settings.',
  },
});

interface PrivacyInfoModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function PrivacyInfoModal({ isOpen, onClose }: PrivacyInfoModalProps) {
  const intl = useIntl();

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="w-[440px]">
        <DialogHeader>
          <DialogTitle className="text-center">{intl.formatMessage(i18n.title)}</DialogTitle>
        </DialogHeader>

        <div>
          <p className="text-text-secondary text-sm mb-3">
            {intl.formatMessage(i18n.description)}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
