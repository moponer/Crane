import type { MessageDescriptor } from 'react-intl';
import type { LiveVoiceAvailabilityResponse_unstable } from '@aaif/goose-acp-client';
import { AudioLines, LoaderCircle, Mic, MicOff, Square } from 'lucide-react';
import { defineMessages, useIntl } from '../i18n';
import { cn } from '../utils';
import { Button } from './ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/Tooltip';
import { isLiveVoiceActive, type LiveVoicePhase } from '../liveVoice/useLiveVoice';

const i18n = defineMessages({
  emptyComposerRequired: {
    id: 'liveVoice.emptyComposerRequired',
    defaultMessage: 'Clear the message and attachments to use Live voice',
  },
  connecting: {
    id: 'liveVoice.connecting',
    defaultMessage: 'Connecting Live voice',
  },
  live: {
    id: 'liveVoice.live',
    defaultMessage: 'Stop Live voice',
  },
  stopping: {
    id: 'liveVoice.stopping',
    defaultMessage: 'Stopping Live voice',
  },
  error: {
    id: 'liveVoice.error',
    defaultMessage: 'Live voice failed. Try again',
  },
  mute: {
    id: 'liveVoice.mute',
    defaultMessage: 'Mute microphone',
  },
  unmute: {
    id: 'liveVoice.unmute',
    defaultMessage: 'Unmute microphone',
  },
  returnToActive: {
    id: 'liveVoice.returnToActive',
    defaultMessage: 'Return to active Live voice',
  },
  disabled: {
    id: 'liveVoice.disabled',
    defaultMessage: 'Live voice is disabled',
  },
  sessionBusy: {
    id: 'liveVoice.sessionBusy',
    defaultMessage: 'Live voice is unavailable while this session is busy',
  },
  requiresAutoMode: {
    id: 'liveVoice.requiresAutoMode',
    defaultMessage: 'Live voice requires Autonomous mode',
  },
  invalidEndpoint: {
    id: 'liveVoice.invalidEndpoint',
    defaultMessage: 'Live voice endpoint is invalid',
  },
});

// The engine returns fixed English availability messages (goose live_voice
// service); map the known ones to i18n and fall back to the raw string.
const ENGINE_MESSAGE_IDS: Record<string, MessageDescriptor> = {
  'Live voice is disabled': i18n.disabled,
  'Live voice is unavailable while this session is busy': i18n.sessionBusy,
  'Live voice requires Autonomous mode': i18n.requiresAutoMode,
  'Live voice endpoint is invalid': i18n.invalidEndpoint,
};

interface LiveVoiceButtonProps {
  availability: LiveVoiceAvailabilityResponse_unstable | null;
  composerEmpty: boolean;
  phase: LiveVoicePhase;
  muted: boolean;
  activeInAnotherSession: boolean;
  onStart: () => void;
  onStop: () => void;
  onToggleMute: () => void;
}

export function LiveVoiceButton({
  availability,
  composerEmpty,
  phase,
  muted,
  activeInAnotherSession,
  onStart,
  onStop,
  onToggleMute,
}: LiveVoiceButtonProps) {
  const intl = useIntl();
  if (availability === null && !isLiveVoiceActive(phase) && !activeInAnotherSession) return null;

  const eligible = activeInAnotherSession || (availability?.status === 'ready' && composerEmpty);
  const stopping = phase === 'stopping';
  const canStart = phase === 'idle' || phase === 'error';
  const canStop = phase === 'connecting' || phase === 'live';
  let label = availability?.message;
  if (availability?.message && ENGINE_MESSAGE_IDS[availability.message]) {
    label = intl.formatMessage(ENGINE_MESSAGE_IDS[availability.message]);
  }
  if (activeInAnotherSession) {
    label = intl.formatMessage(i18n.returnToActive);
  } else if (phase === 'connecting') {
    label = intl.formatMessage(i18n.connecting);
  } else if (phase === 'live') {
    label = intl.formatMessage(i18n.live);
  } else if (phase === 'stopping') {
    label = intl.formatMessage(i18n.stopping);
  } else if (!composerEmpty) {
    label = intl.formatMessage(i18n.emptyComposerRequired);
  } else if (availability?.status === 'ready' && phase === 'error') {
    label = intl.formatMessage(i18n.error);
  }
  const disabled = activeInAnotherSession ? false : canStart ? !eligible : stopping;

  return (
    <>
      {phase === 'live' && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              shape="round"
              onClick={onToggleMute}
              aria-label={intl.formatMessage(muted ? i18n.unmute : i18n.mute)}
              data-testid="live-voice-mute-button"
              aria-pressed={muted}
            >
              {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{intl.formatMessage(muted ? i18n.unmute : i18n.mute)}</TooltipContent>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              shape="round"
              disabled={disabled}
              onClick={activeInAnotherSession ? onStart : canStop ? onStop : onStart}
              aria-label={label}
              data-testid="live-voice-button"
              data-eligible={eligible}
              data-phase={phase}
              className={cn(
                'transition-colors',
                canStop && 'text-text-danger hover:opacity-80 cursor-pointer',
                phase === 'error' && 'text-text-danger hover:opacity-80 cursor-pointer',
                phase === 'idle' && eligible && 'text-text-primary/70 cursor-pointer',
                disabled && 'text-text-secondary opacity-50'
              )}
            >
              {phase === 'connecting' || stopping ? (
                <LoaderCircle className="w-4 h-4 animate-spin" />
              ) : canStop ? (
                <Square className="w-4 h-4" />
              ) : (
                <AudioLines className="w-4 h-4" />
              )}
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </>
  );
}
