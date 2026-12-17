import { useEffect, useState } from 'react';
import MarkdownContent from './MarkdownContent';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible';
import Expand from './ui/Expand';
import { AppEvents } from '../constants/events';
import type { ShowThinking } from '../utils/settings';
import { defineMessages, useIntl } from '../i18n';

const i18n = defineMessages({
  label: {
    id: 'thinkingContent.label',
    defaultMessage: 'Thinking',
  },
  labelWithSeconds: {
    id: 'thinkingContent.labelWithSeconds',
    defaultMessage: 'Thought for {seconds}s',
  },
});

interface ThinkingContentProps {
  content: string;
  isStreaming?: boolean;
  durationSec?: number | null;
}

export default function ThinkingContent({ content, durationSec = null }: ThinkingContentProps) {
  const intl = useIntl();
  const [showThinking, setShowThinking] = useState<ShowThinking | null>(null);
  const [manualToggle, setManualToggle] = useState<boolean | null>(null);

  useEffect(() => {
    const loadShowThinking = () => {
      window.electron.getSetting('showThinking').then(setShowThinking);
    };

    loadShowThinking();
    window.addEventListener(AppEvents.SHOW_THINKING_CHANGED, loadShowThinking);

    return () => {
      window.removeEventListener(AppEvents.SHOW_THINKING_CHANGED, loadShowThinking);
    };
  }, []);

  // Wait for the setting so 'never' and 'always' do not flash a collapsed block.
  if (showThinking === null || showThinking === 'never') {
    return null;
  }

  const expanded = manualToggle !== null ? manualToggle : showThinking === 'always';
  // 进行中的实时计时显示在输入框上方的状态行（BaseChat composerStatus）；
  // 这里只在结束后显示最终耗时。
  const label =
    durationSec != null
      ? intl.formatMessage(i18n.labelWithSeconds, { seconds: durationSec })
      : intl.formatMessage(i18n.label);

  return (
    <Collapsible open={expanded} onOpenChange={(open) => setManualToggle(open)} className="mb-1.5">
      <CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-text-tertiary transition-colors cursor-pointer hover:text-text-secondary">
        <Expand size={3} isExpanded={expanded} />
        <span>{label}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="ml-[18px] mt-1 text-xs leading-5 text-text-secondary">
          <MarkdownContent content={content} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
