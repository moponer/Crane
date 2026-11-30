import { useState, useEffect } from 'react';
import { Ban, Check, CheckCheck, X } from 'lucide-react';
import { Button } from './ui/button';
import type { Permission } from '../types/permissions';
import { resolveAcpPermissionRequest } from '../acp/permissionRequests';
import { defineMessages, useIntl } from '../i18n';

const i18n = defineMessages({
  allowOnce: {
    id: 'toolApprovalButtons.allowOnce',
    defaultMessage: 'Allow Once',
  },
  alwaysAllow: {
    id: 'toolApprovalButtons.alwaysAllow',
    defaultMessage: 'Always Allow',
  },
  deny: {
    id: 'toolApprovalButtons.deny',
    defaultMessage: 'Deny',
  },
  neverAllow: {
    id: 'toolApprovalButtons.neverAllow',
    defaultMessage: 'Never allow',
  },
  allowedOnce: {
    id: 'toolApprovalButtons.allowedOnce',
    defaultMessage: 'Allowed once',
  },
  alwaysAllowed: {
    id: 'toolApprovalButtons.alwaysAllowed',
    defaultMessage: 'Always allowed',
  },
  denied: {
    id: 'toolApprovalButtons.denied',
    defaultMessage: 'Denied',
  },
  deniedOnce: {
    id: 'toolApprovalButtons.deniedOnce',
    defaultMessage: 'Denied once',
  },
  cancelled: {
    id: 'toolApprovalButtons.cancelled',
    defaultMessage: 'Cancelled',
  },
  staleApprovalRequest: {
    id: 'toolApprovalButtons.staleApprovalRequest',
    defaultMessage: 'This approval request is no longer active.',
  },
});

const globalApprovalState = new Map<
  string,
  {
    decision: Permission | null;
    isClicked: boolean;
  }
>();

export interface ToolApprovalData {
  generation?: string;
  id: string;
  toolName: string;
  prompt?: string;
  sessionId: string;
  isClicked?: boolean;
}

export default function ToolApprovalButtons({ data }: { data: ToolApprovalData }) {
  const intl = useIntl();
  const { generation, id, toolName, prompt, sessionId, isClicked: initialIsClicked } = data;
  const approvalStateKey = generation ?? id;

  const storedState = globalApprovalState.get(approvalStateKey);
  const [decision, setDecision] = useState<Permission | null>(storedState?.decision ?? null);
  const [isClicked, setIsClicked] = useState(storedState?.isClicked ?? initialIsClicked ?? false);
  const [approvalError, setApprovalError] = useState<string | null>(null);

  const setResolvedDecision = (action: Permission) => {
    setDecision(action);
    setIsClicked(true);
    setApprovalError(null);
  };

  useEffect(() => {
    const currentState = globalApprovalState.get(approvalStateKey);
    if (currentState) {
      setDecision(currentState.decision);
      setIsClicked(currentState.isClicked);
    } else {
      setDecision(null);
      setIsClicked(initialIsClicked ?? false);
    }
    setApprovalError(null);
  }, [approvalStateKey, initialIsClicked]);

  useEffect(() => {
    // Keep the replay cache bounded: each entry is keyed by an approval
    // generation, so long sessions would otherwise grow it without limit.
    if (globalApprovalState.size > 200 && !globalApprovalState.has(approvalStateKey)) {
      const oldest = globalApprovalState.keys().next().value;
      if (oldest !== undefined) globalApprovalState.delete(oldest);
    }
    globalApprovalState.set(approvalStateKey, { decision, isClicked });
  }, [approvalStateKey, decision, isClicked]);

  const handleAction = async (action: Permission) => {
    try {
      if (resolveAcpPermissionRequest(sessionId, id, generation, action)) {
        setResolvedDecision(action);
      } else {
        setApprovalError(intl.formatMessage(i18n.staleApprovalRequest));
      }
    } catch (err) {
      console.error('Error confirming tool action:', err);
    }
  };

  if (isClicked && decision) {
    const statusMessages: Record<Permission, string> = {
      allow_once: intl.formatMessage(i18n.allowedOnce),
      always_allow: intl.formatMessage(i18n.alwaysAllowed),
      always_deny: intl.formatMessage(i18n.denied),
      deny_once: intl.formatMessage(i18n.deniedOnce),
      cancel: intl.formatMessage(i18n.cancelled),
    };
    const DecisionIcon =
      decision === 'always_deny'
        ? Ban
        : decision === 'allow_once'
          ? Check
          : decision === 'always_allow'
            ? CheckCheck
            : X;
    const decisionTone =
      decision === 'always_deny'
        ? 'text-text-danger'
        : decision === 'allow_once' || decision === 'always_allow'
          ? 'text-text-success'
          : 'text-text-secondary';
    return (
      <div className="mt-3 inline-flex items-center gap-2 rounded-lg border border-border-primary bg-background-primary px-2.5 py-1.5 text-xs">
        <DecisionIcon className={`size-3.5 shrink-0 ${decisionTone}`} />
        <span className="text-text-secondary">{toolName}</span>
        <span className="text-text-primary">{statusMessages[decision]}</span>
      </div>
    );
  }

  return (
    <>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="mr-auto text-text-tertiary hover:text-text-danger"
          onClick={() => handleAction('always_deny')}
        >
          <Ban className="size-3.5" />
          {intl.formatMessage(i18n.neverAllow)}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => handleAction('deny_once')}>
          <X className="size-3.5" />
          {intl.formatMessage(i18n.deny)}
        </Button>
        {!prompt && (
          <Button variant="outline" size="sm" onClick={() => handleAction('always_allow')}>
            <CheckCheck className="size-3.5" />
            {intl.formatMessage(i18n.alwaysAllow)}
          </Button>
        )}
        <Button variant="default" size="sm" onClick={() => handleAction('allow_once')}>
          <Check className="size-3.5" />
          {intl.formatMessage(i18n.allowOnce)}
        </Button>
      </div>
      {approvalError && (
        <p className="text-sm text-text-danger mt-2" role="alert">
          {approvalError}
        </p>
      )}
    </>
  );
}
