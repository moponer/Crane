import { ModeSection } from '../mode/ModeSection';
import { DictationSettings } from '../dictation/DictationSettings';
import { SecurityToggle } from '../security/SecurityToggle';
import { ResponseStylesSection } from '../response_styles/ResponseStylesSection';
import { ShowThinkingSetting } from '../response_styles/ShowThinkingSetting';
import { GoosehintsSection } from './GoosehintsSection';
import { GlobalHintsSection } from './GlobalHintsSection';
import { LiveVoiceSettings } from './LiveVoiceSettings';
import { SpellcheckToggle } from './SpellcheckToggle';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';
import { Button } from '../../ui/button';
import { useNavigate } from 'react-router';
import { defineMessages, useIntl } from '../../../i18n';

const i18n = defineMessages({
  modeTitle: {
    id: 'chatSettings.modeTitle',
    defaultMessage: 'Default Mode',
  },
  modeDescription: {
    id: 'chatSettings.modeDescription',
    defaultMessage:
      'Choose the default mode Crane uses for new sessions. Existing sessions keep their current mode.',
  },
  responseStylesTitle: {
    id: 'chatSettings.responseStylesTitle',
    defaultMessage: 'Response Styles',
  },
  responseStylesDescription: {
    id: 'chatSettings.responseStylesDescription',
    defaultMessage: 'Choose how Crane should format and style its responses',
  },
  permissionRulesTitle: {
    id: 'chatSettings.permissionRulesTitle',
    defaultMessage: 'Permission rules',
  },
  permissionRulesDescription: {
    id: 'chatSettings.permissionRulesDescription',
    defaultMessage: 'Review which tools may run without asking and which are always blocked.',
  },
  openPermissionRules: {
    id: 'chatSettings.openPermissionRules',
    defaultMessage: 'Open permission rules',
  },
});

export default function ChatSettingsSection() {
  const intl = useIntl();
  const navigate = useNavigate();

  return (
    <div className="space-y-4 pr-4 pb-8 mt-1">
      <Card className="pb-2 rounded-lg">
        <CardHeader className="pb-0">
          <CardTitle className="">{intl.formatMessage(i18n.modeTitle)}</CardTitle>
          <CardDescription>{intl.formatMessage(i18n.modeDescription)}</CardDescription>
        </CardHeader>
        <CardContent className="px-2">
          <ModeSection />
        </CardContent>
      </Card>

      <Card className="pb-2 rounded-lg">
        <CardContent className="px-2">
          <GlobalHintsSection />
        </CardContent>
      </Card>

      <Card className="pb-2 rounded-lg">
        <CardContent className="px-2">
          <GoosehintsSection />
        </CardContent>
      </Card>

      <Card className="pb-2 rounded-lg">
        <CardContent className="px-2">
          <LiveVoiceSettings />
          <DictationSettings />
          <SpellcheckToggle />
        </CardContent>
      </Card>

      <Card className="pb-2 rounded-lg">
        <CardHeader className="pb-0">
          <CardTitle className="">{intl.formatMessage(i18n.responseStylesTitle)}</CardTitle>
          <CardDescription>{intl.formatMessage(i18n.responseStylesDescription)}</CardDescription>
        </CardHeader>
        <CardContent className="px-2">
          <ResponseStylesSection />
          <ShowThinkingSetting />
        </CardContent>
      </Card>

      <Card className="pb-2 rounded-lg">
        <CardHeader className="pb-0">
          <CardTitle className="">{intl.formatMessage(i18n.permissionRulesTitle)}</CardTitle>
          <CardDescription>{intl.formatMessage(i18n.permissionRulesDescription)}</CardDescription>
        </CardHeader>
        <CardContent className="px-2 pt-3">
          <Button variant="secondary" size="sm" onClick={() => navigate('/permission')}>
            {intl.formatMessage(i18n.openPermissionRules)}
          </Button>
        </CardContent>
      </Card>

      <Card className="pb-2 rounded-lg">
        <CardContent className="px-2">
          <SecurityToggle />
        </CardContent>
      </Card>
    </div>
  );
}
