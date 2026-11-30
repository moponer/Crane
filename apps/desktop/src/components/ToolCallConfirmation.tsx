import type { ActionRequired } from '../types/message';
import { ShieldAlert } from 'lucide-react';
import { defineMessages, useIntl } from '../i18n';
import { snakeToTitleCase } from '../utils';
import ToolApprovalButtons from './ToolApprovalButtons';
import { ToolCallArguments, type ToolCallArgumentValue } from './ToolCallArguments';

const i18n = defineMessages({
  allowToolCallWithName: {
    id: 'toolConfirmation.allowToolCallWithName',
    defaultMessage: 'Allow {toolName}?',
  },
  gooseWouldLikeToCallWithName: {
    id: 'toolConfirmation.gooseWouldLikeToCallWithName',
    defaultMessage: 'Crane would like to call {toolName}. Allow?',
  },
  approvalRequired: {
    id: 'toolConfirmation.approvalRequired',
    defaultMessage: 'Approval required',
  },
});

function formatToolName(fullName: string): string {
  const delimiterIndex = fullName.lastIndexOf('__');
  const shortName = delimiterIndex === -1 ? fullName : fullName.substring(delimiterIndex + 2);
  return snakeToTitleCase(shortName);
}

type ToolConfirmationData = Extract<ActionRequired['data'], { actionType: 'toolConfirmation' }>;

interface ToolConfirmationProps {
  sessionId: string;
  isClicked: boolean;
  actionRequiredContent: ActionRequired & { type: 'actionRequired' };
}

export default function ToolConfirmation({
  sessionId,
  isClicked,
  actionRequiredContent,
}: ToolConfirmationProps) {
  const intl = useIntl();
  const data = actionRequiredContent.data as ToolConfirmationData;
  const { generation, id, toolName, arguments: toolArguments, prompt } = data;
  const displayName = formatToolName(toolName);

  return (
    <div className="goose-message-content overflow-hidden rounded-xl border border-border-warning/70 bg-background-primary shadow-sm">
      <div className="flex items-start gap-2 border-b border-border-warning/50 bg-background-warning/5 px-4 py-2.5">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-text-warning" />
        <div className="min-w-0">
          <p className="text-xs font-semibold text-text-warning">
            {intl.formatMessage(i18n.approvalRequired)}
          </p>
          <p className="mt-0.5 text-xs text-text-secondary">
            {prompt
              ? intl.formatMessage(i18n.allowToolCallWithName, { toolName: displayName })
              : intl.formatMessage(i18n.gooseWouldLikeToCallWithName, { toolName: displayName })}
          </p>
        </div>
      </div>
      <div className="px-4 pb-3 pt-2">
        {prompt && <div className="pb-2 text-xs text-text-secondary">{prompt}</div>}
        <ToolCallArguments args={toolArguments as Record<string, ToolCallArgumentValue>} />
        <ToolApprovalButtons
          data={{ generation, id, toolName, prompt: prompt ?? undefined, sessionId, isClicked }}
        />
      </div>
    </div>
  );
}
