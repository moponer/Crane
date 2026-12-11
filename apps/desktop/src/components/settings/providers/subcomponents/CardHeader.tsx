import { memo } from 'react';
import { GreenCheckButton } from './buttons/CardButtons';
import { ConfiguredProviderTooltipMessage, ProviderDescription } from './utils/StringUtils';
import ProviderLogo from '../modal/subcomponents/ProviderLogo';
import { useIntl } from '../../../../i18n';

interface CardHeaderProps {
  name: string;
  providerName: string;
  description: string;
  isConfigured: boolean;
}

// Make CardTitle a proper React component
const CardTitle = memo(({ name }: { name: string }) => {
  return <h3 className="text-base font-medium text-text-primary truncate mr-2">{name}</h3>;
});
CardTitle.displayName = 'CardTitle';

// Properly type ProviderNameAndStatus props
interface ProviderNameAndStatusProps {
  name: string;
  providerName: string;
  isConfigured: boolean;
}

const ProviderNameAndStatus = memo(
  ({ name, providerName, isConfigured }: ProviderNameAndStatusProps) => {
    const intl = useIntl();
    return (
      <div className="flex items-center justify-between w-full">
        <div className="flex min-w-0 items-center gap-2">
          <ProviderLogo providerName={providerName} displayName={name} compact />
          <CardTitle name={name} />
        </div>

        {/* Configured state: Green check */}
        {isConfigured && <GreenCheckButton tooltip={ConfiguredProviderTooltipMessage(intl, name)} />}
      </div>
    );
  }
);
ProviderNameAndStatus.displayName = 'ProviderNameAndStatus';

// Add a container div to the CardHeader
const CardHeader = memo(function CardHeader({
  name,
  providerName,
  description,
  isConfigured,
}: CardHeaderProps) {
  return (
    <>
      <ProviderNameAndStatus name={name} providerName={providerName} isConfigured={isConfigured} />
      <ProviderDescription description={description} />
    </>
  );
});
CardHeader.displayName = 'CardHeader';

export default CardHeader;
