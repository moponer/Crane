import { ArrowUp } from 'lucide-react';
import { defineMessages, useIntl } from '../i18n';

const i18n = defineMessages({
  dropOverlay: {
    id: 'fileDrop.dropOverlay',
    defaultMessage: 'Drop images or files to attach',
  },
});

export function FileDropOverlay() {
  const intl = useIntl();

  return (
    <div
      className="file-drop-overlay pointer-events-none fixed inset-0 z-[9999] flex items-center justify-center"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-border-primary bg-background-primary px-6 py-5 shadow-lg">
        <div className="flex size-11 items-center justify-center rounded-full bg-background-inverse text-text-inverse">
          <ArrowUp className="size-5" strokeWidth={2.25} />
        </div>
        <span className="text-base font-medium text-text-primary">
          {intl.formatMessage(i18n.dropOverlay)}
        </span>
      </div>
    </div>
  );
}
