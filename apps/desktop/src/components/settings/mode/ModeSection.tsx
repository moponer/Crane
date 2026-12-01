import { useEffect, useState } from 'react';
import { all_goose_modes, ModeSelectionItem } from './ModeSelectionItem';
import { useConfig } from '../../ConfigContext';
import { defineMessages, useIntl } from '../../../i18n';

const i18n = defineMessages({
  noSandboxWarning: {
    id: 'modeSection.noSandboxWarning',
    defaultMessage:
      'Crane runs tools with your user permissions and has no OS-level sandbox. Review commands before approving them.',
  },
});

export const ModeSection = () => {
  const intl = useIntl();
  // 与引擎一致：未设置 GOOSE_MODE 时新会话默认需要人工确认。
  const [currentMode, setCurrentMode] = useState('approve');
  const { config, upsert } = useConfig();

  const handleModeChange = async (newMode: string) => {
    try {
      await upsert('GOOSE_MODE', newMode, false);
      setCurrentMode(newMode);
    } catch (error) {
      console.error('Error updating permission mode:', error);
      throw new Error(`Failed to store new permission mode: ${newMode}`, { cause: error });
    }
  };

  useEffect(() => {
    const mode = config.GOOSE_MODE as string | undefined;
    if (mode) {
      setCurrentMode(mode);
    }
  }, [config.GOOSE_MODE]);

  return (
    <div className="space-y-3">
      <p className="rounded-md border border-border-warning/40 bg-background-warning/10 px-3 py-2 text-xs text-text-warning">
        {intl.formatMessage(i18n.noSandboxWarning)}
      </p>
      <div className="space-y-1">
        {all_goose_modes.map((mode) => (
          <ModeSelectionItem
            key={mode.key}
            mode={mode}
            currentMode={currentMode}
            showDescription={true}
            isApproveModeConfigure={false}
            handleModeChange={handleModeChange}
          />
        ))}
      </div>
    </div>
  );
};
