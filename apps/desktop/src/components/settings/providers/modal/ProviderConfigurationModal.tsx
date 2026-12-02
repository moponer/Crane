import { useState, Fragment } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../ui/dialog';
import DefaultProviderSetupForm, {
  ConfigInput,
} from './subcomponents/forms/DefaultProviderSetupForm';
import ProviderSetupActions from './subcomponents/ProviderSetupActions';
import ProviderLogo from './subcomponents/ProviderLogo';
import { SecureStorageNotice } from './subcomponents/SecureStorageNotice';
import { providerConfigSubmitHandler } from './subcomponents/handlers/DefaultSubmitHandler';
import {
  acpAuthenticateProvider,
  acpDeleteCustomProvider,
  acpDeleteProviderConfig,
  acpSaveProviderConfig,
} from '../../../../acp/providers';
import { useModelAndProvider } from '../../../ModelAndProviderContext';
import { AlertTriangle, LogIn } from 'lucide-react';
import type { ProviderDetails } from '../../../../types/providers';
import { Button } from '../../../../components/ui/button';
import { errorMessage } from '../../../../utils/conversionUtils';
import { useProviderDeviceCode } from '../../../../hooks/useProviderDeviceCode';
import AcpReadinessPanel from '../AcpReadinessPanel';
import { defineMessages, useIntl } from '../../../../i18n';
import HuggingFaceSignInPrompt from '../../auth/HuggingFaceSignInPrompt';
import { isProviderConfigured } from '../../../../utils/providers';
import { formatProviderDescription } from '../../../../utils/providerDescriptions';

const i18n = defineMessages({
  deleteConfigHeader: {
    id: 'providerConfigurationModal.deleteConfigHeader',
    defaultMessage: 'Delete configuration for {providerName}',
  },
  configureHeader: {
    id: 'providerConfigurationModal.configureHeader',
    defaultMessage: 'Configure {providerName}',
  },
  cannotDeleteActive: {
    id: 'providerConfigurationModal.cannotDeleteActive',
    defaultMessage:
      "You cannot delete this provider while it's currently in use. Please switch to a different model first.",
  },
  deleteConfirmation: {
    id: 'providerConfigurationModal.deleteConfirmation',
    defaultMessage: 'This will permanently delete the current provider configuration.',
  },
  oauthSignInDescription: {
    id: 'providerConfigurationModal.oauthSignInDescription',
    defaultMessage: 'Sign in with your {providerName} account to use this provider',
  },
  addApiKeyDescription: {
    id: 'providerConfigurationModal.addApiKeyDescription',
    defaultMessage: 'Fill in this provider’s configuration to connect it to Crane',
  },
  oauthLoginFailed: {
    id: 'providerConfigurationModal.oauthLoginFailed',
    defaultMessage: 'OAuth login failed: {error}',
  },
  parameterRequired: {
    id: 'providerConfigurationModal.parameterRequired',
    defaultMessage: '{paramName} is required',
  },
  errorTitle: {
    id: 'providerConfigurationModal.errorTitle',
    defaultMessage: 'Error',
  },
  errorCheckingConfig: {
    id: 'providerConfigurationModal.errorCheckingConfig',
    defaultMessage: 'There was an error checking this provider configuration.',
  },
  checkConfigAgain: {
    id: 'providerConfigurationModal.checkConfigAgain',
    defaultMessage: 'Check your configuration again to use this provider.',
  },
  goBack: {
    id: 'providerConfigurationModal.goBack',
    defaultMessage: 'Go Back',
  },
  signingIn: {
    id: 'providerConfigurationModal.signingIn',
    defaultMessage: 'Signing in...',
  },
  signInWith: {
    id: 'providerConfigurationModal.signInWith',
    defaultMessage: 'Sign in with {providerName}',
  },
  browserWindowHint: {
    id: 'providerConfigurationModal.browserWindowHint',
    defaultMessage: 'A browser window will open for you to complete the login.',
  },
  deviceCodeFlowHint: {
    id: 'providerConfigurationModal.deviceCodeFlowHint',
    defaultMessage:
      'A browser window will open. The verification code will appear here so you can enter it to complete sign-in.',
  },
  externalSetupIntro: {
    id: 'providerConfigurationModal.externalSetupIntro',
    defaultMessage: 'This provider is configured outside of Crane. Follow these steps:',
  },
  chooseModel: {
    id: 'providerConfigurationModal.chooseModel',
    defaultMessage: 'Choose model',
  },
  seeDocumentation: {
    id: 'providerConfigurationModal.seeDocumentation',
    defaultMessage: 'See the <link>documentation</link> for more details.',
  },
  cancel: {
    id: 'providerConfigurationModal.cancel',
    defaultMessage: 'Cancel',
  },
  removeConfiguration: {
    id: 'providerConfigurationModal.removeConfiguration',
    defaultMessage: 'Remove Configuration',
  },
  close: {
    id: 'providerConfigurationModal.close',
    defaultMessage: 'Close',
  },
  huggingFaceOAuthDescription: {
    id: 'providerConfigurationModal.huggingFaceOAuthDescription',
    defaultMessage:
      'Sign in to use Hugging Face Inference Providers without manually entering an API token.',
  },
  deviceCodeVisit: {
    id: 'providerConfigurationModal.deviceCodeVisit',
    defaultMessage: 'Visit',
  },
  deviceCodeAndEnter: {
    id: 'providerConfigurationModal.deviceCodeAndEnter',
    defaultMessage: 'and enter:',
  },
  deviceCodeCopy: {
    id: 'providerConfigurationModal.deviceCodeCopy',
    defaultMessage: 'Copy',
  },
});

/** Render a setup step string, turning `backtick` spans into <code> and newlines into <br/>. */
function renderSetupStep(text: string) {
  // Split on backtick-wrapped segments
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={i}
          className="px-1 py-0.5 rounded bg-background-secondary text-xs font-mono break-all"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    // Handle newlines within text
    const lines = part.split('\n');
    return (
      <Fragment key={i}>
        {lines.map((line, j) => (
          <Fragment key={j}>
            {j > 0 && <br />}
            {line}
          </Fragment>
        ))}
      </Fragment>
    );
  });
}

interface ProviderConfigurationModalProps {
  provider: ProviderDetails;
  onClose: () => void;
  onConfigured?: (provider: ProviderDetails) => void;
}

export default function ProviderConfigurationModal({
  provider,
  onClose,
  onConfigured,
}: ProviderConfigurationModalProps) {
  const intl = useIntl();
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const { getCurrentModelAndProvider } = useModelAndProvider();
  const [configValues, setConfigValues] = useState<Record<string, ConfigInput>>({});
  const [showDeleteConfirmation, setShowDeleteConfirmation] = useState(false);
  const [isActiveProvider, setIsActiveProvider] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isOAuthLoading, setIsOAuthLoading] = useState(false);
  const { deviceCode, clearDeviceCode } = useProviderDeviceCode(provider.name);

  let primaryParameters = provider.metadata.config_keys.filter((param) => param.primary);
  if (primaryParameters.length === 0) {
    primaryParameters = provider.metadata.config_keys;
  }

  const configKeys = provider.metadata.config_keys.filter((key) => !key.oauth_flow);
  const hasOAuth = provider.metadata.config_keys.some((key) => key.oauth_flow);
  const hasConfig = configKeys.length > 0;
  const hasDeviceCodeFlow = provider.metadata.config_keys.some((key) => key.device_code_flow);
  const isHuggingFaceProvider = provider.name === 'huggingface';

  const isConfigured = isProviderConfigured(provider);
  const headerText = showDeleteConfirmation
    ? intl.formatMessage(i18n.deleteConfigHeader, { providerName: provider.metadata.display_name })
    : intl.formatMessage(i18n.configureHeader, { providerName: provider.metadata.display_name });

  const isExternalSetup =
    provider.metadata.config_keys.length === 0 &&
    provider.metadata.setup_steps &&
    provider.metadata.setup_steps.length > 0;
  const usesAcpSetup = isExternalSetup && provider.uses_acp;

  const descriptionText = showDeleteConfirmation
    ? isActiveProvider
      ? intl.formatMessage(i18n.cannotDeleteActive)
      : intl.formatMessage(i18n.deleteConfirmation)
    : hasOAuth
      ? intl.formatMessage(i18n.oauthSignInDescription, {
          providerName: provider.metadata.display_name,
        })
      : isExternalSetup
        ? formatProviderDescription(provider, intl)
        : intl.formatMessage(i18n.addApiKeyDescription);

  const handleOAuthLogin = async () => {
    setIsOAuthLoading(true);
    clearDeviceCode();
    setError(null);
    try {
      if (hasConfig) {
        const fields: { key: string; value: string }[] = [];
        for (const key of configKeys) {
          const entry = configValues[key.name];
          const value =
            entry?.value ?? (typeof entry?.serverValue === 'string' ? entry.serverValue : null);
          if (value) {
            fields.push({ key: key.name, value });
          }
        }
        if (fields.length > 0) {
          await acpSaveProviderConfig(provider.name, fields);
        }
      }
      await acpAuthenticateProvider(provider.name);
      if (onConfigured) {
        onConfigured(provider);
      } else {
        onClose();
      }
    } catch (err) {
      setError(intl.formatMessage(i18n.oauthLoginFailed, { error: errorMessage(err) }));
    } finally {
      setIsOAuthLoading(false);
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();

    setValidationErrors({});

    const parameters = provider.metadata.config_keys || [];
    const errors: Record<string, string> = {};

    parameters.forEach((parameter) => {
      const entry = configValues[parameter.name];
      const hasValue = Boolean(entry?.value);
      const hasServerValue =
        entry?.serverValue != null &&
        (typeof entry.serverValue === 'string' || 'maskedValue' in entry.serverValue);
      const untouchedDefault =
        entry === undefined &&
        parameter.default !== undefined &&
        parameter.default !== null &&
        parameter.default.trim() !== '';
      if (parameter.required && !hasValue && !hasServerValue && !untouchedDefault) {
        errors[parameter.name] = intl.formatMessage(i18n.parameterRequired, {
          paramName: parameter.name,
        });
      }
    });

    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors);
      return;
    }

    const toSubmit: Record<string, string> = {};
    for (const [key, entry] of Object.entries(configValues)) {
      if (entry.value) {
        toSubmit[key] = entry.value;
      } else if (typeof entry.serverValue === 'string' && entry.serverValue) {
        toSubmit[key] = entry.serverValue;
      }
    }
    // 没动过的必填字段：把默认值显式保存下来，这样“配置”是一次真实动作，
    // 而不是因为引擎把默认值当成了已配置。
    for (const parameter of parameters) {
      if (
        parameter.required &&
        configValues[parameter.name] === undefined &&
        parameter.default != null &&
        parameter.default.trim() !== ''
      ) {
        toSubmit[parameter.name] = parameter.default;
      }
    }

    try {
      await providerConfigSubmitHandler(provider, toSubmit);
      if (onConfigured) {
        onConfigured(provider);
      } else {
        onClose();
      }
    } catch (error) {
      setError(errorMessage(error));
    }
  };

  const handleCancel = () => {
    onClose();
  };

  const handleDelete = async () => {
    try {
      const providerModel = await getCurrentModelAndProvider();
      if (provider.name === providerModel.provider) {
        setIsActiveProvider(true);
        setShowDeleteConfirmation(true);
        return;
      }
    } catch (error) {
      console.error('Failed to check current provider:', error);
    }

    setIsActiveProvider(false);
    setShowDeleteConfirmation(true);
  };

  const handleConfirmDelete = async () => {
    if (isActiveProvider) {
      return;
    }

    const isCustomProvider = provider.provider_type === 'Custom';

    if (isCustomProvider) {
      await acpDeleteCustomProvider(provider.name);
    } else {
      // Deletes all config/secret fields and cleans up provider-specific cache
      // (e.g. OAuth tokens) server-side.
      await acpDeleteProviderConfig(provider.name);
    }

    onClose();
  };

  const getModalIcon = () => {
    if (showDeleteConfirmation) {
      return (
        <AlertTriangle
          className={isActiveProvider ? 'text-text-warning' : 'text-text-danger'}
          size={24}
        />
      );
    }
    return <ProviderLogo providerName={provider.name} />;
  };

  return (
    <>
      <Dialog open={!!error} onOpenChange={(open) => !open && setError(null)}>
        <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
          <DialogTitle className="flex items-center gap-2">
            {intl.formatMessage(i18n.errorTitle)}
          </DialogTitle>
          <DialogDescription className="text-inherit text-base">
            {intl.formatMessage(i18n.errorCheckingConfig)}
          </DialogDescription>
          <pre className="ml-2">{error}</pre>
          <div>{intl.formatMessage(i18n.checkConfigAgain)}</div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setError(null)}>
              {intl.formatMessage(i18n.goBack)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!error} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-[600px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {getModalIcon()}
              {headerText}
            </DialogTitle>
            <DialogDescription>{descriptionText}</DialogDescription>
          </DialogHeader>

          <div className="py-4">
            {/* Contains information used to set up each provider */}
            {/* Only show the form when NOT in delete confirmation mode */}
            {!showDeleteConfirmation && (
              <>
                {hasOAuth && (
                  <div className="flex flex-col items-center gap-4 py-6">
                    <Button
                      onClick={handleOAuthLogin}
                      disabled={isOAuthLoading}
                      className="flex items-center gap-2 px-6 py-3"
                      size="lg"
                    >
                      <LogIn size={20} />
                      {isOAuthLoading
                        ? intl.formatMessage(i18n.signingIn)
                        : intl.formatMessage(i18n.signInWith, {
                            providerName: provider.metadata.display_name,
                          })}
                    </Button>
                    {hasDeviceCodeFlow && isOAuthLoading && deviceCode ? (
                      <div className="flex flex-col items-center gap-2">
                        <p className="text-sm text-text-secondary text-center">
                          {intl.formatMessage(i18n.deviceCodeVisit)}{' '}
                          <a
                            href="#"
                            onClick={(e) => {
                              e.preventDefault();
                              window.electron.openExternal(deviceCode.verificationUri);
                            }}
                            className="underline"
                          >
                            {deviceCode.verificationUri}
                          </a>{' '}
                          {intl.formatMessage(i18n.deviceCodeAndEnter)}
                        </p>
                        <div className="flex items-center gap-2">
                          <code className="text-xl font-mono tracking-widest bg-background-secondary px-4 py-2 rounded">
                            {deviceCode.userCode}
                          </code>
                          <button
                            type="button"
                            onClick={() => navigator.clipboard.writeText(deviceCode.userCode)}
                            className="text-xs text-text-secondary hover:text-text-primary underline"
                          >
                            {intl.formatMessage(i18n.deviceCodeCopy)}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-sm text-text-secondary text-center">
                        {hasDeviceCodeFlow
                          ? intl.formatMessage(i18n.deviceCodeFlowHint)
                          : intl.formatMessage(i18n.browserWindowHint)}
                      </p>
                    )}
                  </div>
                )}

                {hasOAuth && hasConfig && (
                  <DefaultProviderSetupForm
                    configValues={configValues}
                    setConfigValues={setConfigValues}
                    provider={{
                      ...provider,
                      metadata: {
                        ...provider.metadata,
                        config_keys: configKeys,
                      },
                    }}
                    validationErrors={validationErrors}
                  />
                )}

                {isHuggingFaceProvider && !hasOAuth && (
                  <HuggingFaceSignInPrompt
                    className="mb-4"
                    description={intl.formatMessage(i18n.huggingFaceOAuthDescription)}
                    onSignedIn={() => {
                      if (onConfigured) {
                        onConfigured(provider);
                      } else {
                        onClose();
                      }
                    }}
                  />
                )}

                {isExternalSetup && (
                  <div className="space-y-3">
                    {usesAcpSetup ? (
                      <AcpReadinessPanel
                        provider={provider}
                        actionLabel={intl.formatMessage(i18n.chooseModel)}
                        removeLabel={intl.formatMessage(i18n.removeConfiguration)}
                        onConfigured={(configured) => onConfigured?.(configured)}
                        onRemove={handleDelete}
                        onError={setError}
                      />
                    ) : (
                      <>
                        <p className="text-sm text-text-secondary">
                          {intl.formatMessage(i18n.externalSetupIntro)}
                        </p>
                        <ol className="ml-5 list-decimal text-sm text-text-primary space-y-2">
                          {provider.metadata.setup_steps?.map((step, i) => (
                            <li key={i}>{renderSetupStep(step)}</li>
                          ))}
                        </ol>
                      </>
                    )}
                    {provider.metadata.model_doc_link && (
                      <p className="text-sm text-text-secondary mt-4">
                        {intl.formatMessage(i18n.seeDocumentation, {
                          link: (chunks: React.ReactNode) => (
                            <a
                              href="#"
                              onClick={(e) => {
                                e.preventDefault();
                                window.electron.openExternal(provider.metadata.model_doc_link);
                              }}
                              className="underline hover:text-text-primary"
                            >
                              {chunks}
                            </a>
                          ),
                        })}
                      </p>
                    )}
                  </div>
                )}

                {!hasOAuth && !isExternalSetup && (
                  <>
                    <DefaultProviderSetupForm
                      configValues={configValues}
                      setConfigValues={setConfigValues}
                      provider={provider}
                      validationErrors={validationErrors}
                    />
                    {primaryParameters.some((parameter) => parameter.secret) &&
                      provider.metadata.config_keys.length > 0 && <SecureStorageNotice />}
                  </>
                )}
              </>
            )}
          </div>

          <DialogFooter>
            {hasOAuth && !showDeleteConfirmation ? (
              <div className="flex gap-2 justify-end">
                <Button variant="outline" onClick={handleCancel}>
                  {intl.formatMessage(i18n.cancel)}
                </Button>
                {isConfigured && (
                  <Button variant="destructive" onClick={handleDelete}>
                    {intl.formatMessage(i18n.removeConfiguration)}
                  </Button>
                )}
              </div>
            ) : usesAcpSetup && !showDeleteConfirmation ? null : isExternalSetup &&
              !showDeleteConfirmation ? (
              <Button type="button" variant="outline" onClick={handleCancel}>
                {intl.formatMessage(i18n.close)}
              </Button>
            ) : (
              <ProviderSetupActions
                primaryParameters={primaryParameters}
                onCancel={handleCancel}
                onSubmit={handleSubmitForm}
                onDelete={handleDelete}
                showDeleteConfirmation={showDeleteConfirmation}
                onConfirmDelete={handleConfirmDelete}
                onCancelDelete={() => {
                  setIsActiveProvider(false);
                  setShowDeleteConfirmation(false);
                }}
                canDelete={isConfigured && !isActiveProvider}
                providerName={provider.metadata.display_name}
                isActiveProvider={isActiveProvider}
              />
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
