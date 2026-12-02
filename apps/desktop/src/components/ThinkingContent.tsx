import { useEffect, useRef, useState } from 'react';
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

export default function ThinkingContent({
  content,
  isStreaming = false,
  durationSec = null,
}: ThinkingContentProps) {
  const intl = useIntl();
  const [showThinking, setShowThinking] = useState<ShowThinking | null>(null);
  const [manualToggle, setManualToggle] = useState<boolean | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number | null>(durationSec);
  const startedRef = useRef<number>(Date.now());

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

  // 流式思考时计时；流结束后停在最后一次读数。
  useEffect(() => {
    if (!isStreaming) return undefined;
    startedRef.current = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.max(1, Math.round((Date.now() - startedRef.current) / 1000)));
    }, 500);
    return () => window.clearInterval(timer);
  }, [isStreaming]);

  // 历史消息/重新挂载时没有本地计时，用消息 usage 里的耗时补上。
  useEffect(() => {
    if (!isStreaming && durationSec != null) {
      setElapsedSec(durationSec);
    }
  }, [isStreaming, durationSec]);

  // Wait for the setting so 'never' and 'always' do not flash a collapsed block.
  if (showThinking === null || showThinking === 'never') {
    return null;
  }

  const expanded = manualToggle !== null ? manualToggle : showThinking === 'always';
  const label =
    elapsedSec === null
      ? intl.formatMessage(i18n.label)
      : intl.formatMessage(i18n.labelWithSeconds, { seconds: elapsedSec });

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
