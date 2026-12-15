/**
 * Hub Component
 *
 * The empty-chat landing screen. Visually it's "Pair with no messages yet" —
 * a large time + greeting above a centered, narrower ChatInput. Submitting
 * creates a session and navigates to /pair so the rest of the chat lifecycle
 * lives there.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useLocation } from 'react-router';
import { defineMessages, useIntl } from '../i18n';
import { AppEvents } from '../constants/events';
import ChatInput from './ChatInput';
import { ChatInputCard } from './ChatInputCard';
import { ChatState } from '../types/chatState';
import 'react-toastify/dist/ReactToastify.css';
import { View, ViewOptions } from '../utils/navigationUtils';
import { useConfig } from './ConfigContext';
import { getEffectiveWorkingDir, getInitialWorkingDir } from '../utils/workingDir';
import { createSession } from '../sessions';
import LoadingGoose from './LoadingGoose';
import CraneAnimated from './icons/CraneAnimated';
import { UserInput } from '../types/message';
import {
  createNextChatExtensionDraft,
  selectNextChatExtensions,
  type NextChatExtensionDraft,
} from '../utils/nextChatExtensions';
import { formatAcpError } from '../acp/errors';
import { toastError } from '../toasts';
import {
  ArrowUpRight,
  Code,
  FileText,
  Globe,
  Monitor,
} from 'lucide-react';
import { cn } from '../utils';
import { formatClockDisplay } from '../utils/timeUtils';
import { acpGetLiveVoiceAvailability } from '../acp/liveVoice';
import type { LiveVoiceAvailabilityResponse_unstable } from '@aaif/goose-acp-client';
import { subscribeToAcpRecovery } from '../acp/acpConnection';
import type { LiveVoiceController } from '../liveVoice/useLiveVoice';

const i18n = defineMessages({
  goodMorning: { id: 'hub.goodMorning', defaultMessage: 'Good morning' },
  goodAfternoon: { id: 'hub.goodAfternoon', defaultMessage: 'Good afternoon' },
  goodEvening: { id: 'hub.goodEvening', defaultMessage: 'Good evening' },
  subtitle: { id: 'hub.subtitle', defaultMessage: 'What would you like to do?' },
  quickStart: { id: 'hub.quickStart', defaultMessage: 'Quick start' },
  starterProjectTitle: {
    id: 'hub.starterProjectTitle',
    defaultMessage: 'Understand this project',
  },
  starterProjectPrompt: {
    id: 'hub.starterProjectPrompt',
    defaultMessage:
      "Walk me through this project's structure and where I should start reading.",
  },
  starterOfficeTitle: {
    id: 'hub.starterOfficeTitle',
    defaultMessage: 'Work on Office files',
  },
  starterOfficePrompt: {
    id: 'hub.starterOfficePrompt',
    defaultMessage: 'Help me work on an Office document (Word, Excel, PPT, or PDF).',
  },
  starterWebTitle: {
    id: 'hub.starterWebTitle',
    defaultMessage: 'Search the web',
  },
  starterWebPrompt: {
    id: 'hub.starterWebPrompt',
    defaultMessage: 'Search the web and summarize the latest information for me.',
  },
  starterDesktopTitle: {
    id: 'hub.starterDesktopTitle',
    defaultMessage: 'Tidy up desktop files',
  },
  starterDesktopPrompt: {
    id: 'hub.starterDesktopPrompt',
    defaultMessage: 'Look at the files on my desktop and organize them by type.',
  },
});

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(interval);
  }, []);

  return formatClockDisplay(now);
}

export default function Hub({
  setView,
  draftRef,
  liveVoice,
}: {
  setView: (view: View, viewOptions?: ViewOptions) => void;
  /** Unsent input of this screen, kept above the route outlet across the unmount. */
  draftRef: RefObject<string>;
  liveVoice: LiveVoiceController;
}) {
  const intl = useIntl();
  const { state } = useLocation();
  const initialWorkingDir = (state as { workingDir?: string } | null)?.workingDir;
  const { extensionsList } = useConfig();
  const [workingDir, setWorkingDir] = useState(initialWorkingDir ?? getInitialWorkingDir());
  const userSelectedWorkingDirRef = useRef(false);
  const [isCreatingSession, setIsCreatingSession] = useState(false);
  const [liveVoiceAvailability, setLiveVoiceAvailability] =
    useState<LiveVoiceAvailabilityResponse_unstable | null>(null);
  const [nextChatExtensionDraft, setNextChatExtensionDraft] =
    useState<NextChatExtensionDraft | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { hour } = useClock();

  // Re-resolve the working dir on mount: GOOSE_WORKING_DIR is fixed at window
  // creation, so a configured remote directory may have changed since then.
  useEffect(() => {
    let active = true;
    void getEffectiveWorkingDir(initialWorkingDir).then((dir) => {
      if (active && !userSelectedWorkingDirRef.current) setWorkingDir(dir);
    });
    return () => {
      active = false;
    };
  }, [initialWorkingDir]);

  useEffect(() => {
    let requestGeneration = 0;
    const requestAvailability = async () => {
      const generation = ++requestGeneration;
      try {
        const availability = await acpGetLiveVoiceAvailability();
        if (generation === requestGeneration) {
          setLiveVoiceAvailability(availability);
        }
      } catch {
        if (generation === requestGeneration) {
          setLiveVoiceAvailability(null);
        }
      }
    };

    void requestAvailability();
    const unsubscribe = subscribeToAcpRecovery((recovering) => {
      if (!recovering) {
        void requestAvailability();
      }
    });

    return () => {
      requestGeneration += 1;
      unsubscribe();
    };
  }, []);

  const greeting = useMemo(() => {
    if (hour < 12) return intl.formatMessage(i18n.goodMorning);
    if (hour < 18) return intl.formatMessage(i18n.goodAfternoon);
    return intl.formatMessage(i18n.goodEvening);
  }, [intl, hour]);

  const draftForMenu = useMemo(
    () => nextChatExtensionDraft ?? createNextChatExtensionDraft(extensionsList),
    [extensionsList, nextChatExtensionDraft]
  );

  // rAF is more reliable than autoFocus across async render boundaries.
  useEffect(() => {
    const frameId = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frameId);
  }, []);

  const handleNextChatExtensionDraftChange = useCallback((draft: NextChatExtensionDraft) => {
    setNextChatExtensionDraft(draft);
  }, []);

  const handleWorkingDirChange = useCallback((dir: string) => {
    userSelectedWorkingDirRef.current = true;
    setWorkingDir(dir);
  }, []);

  const [prefill, setPrefill] = useState('');

  // Starter prompts land in the composer for editing instead of being sent
  // directly: the click is a head start, not a commitment.
  const applyStarter = useCallback(
    (prompt: string) => {
      if (draftRef.current !== undefined) draftRef.current = '';
      setPrefill('');
      requestAnimationFrame(() => {
        setPrefill(prompt);
        requestAnimationFrame(() => inputRef.current?.focus());
      });
    },
    [draftRef]
  );

  const starters = [
    { icon: Code, title: i18n.starterProjectTitle, prompt: i18n.starterProjectPrompt },
    { icon: FileText, title: i18n.starterOfficeTitle, prompt: i18n.starterOfficePrompt },
    { icon: Globe, title: i18n.starterWebTitle, prompt: i18n.starterWebPrompt },
    { icon: Monitor, title: i18n.starterDesktopTitle, prompt: i18n.starterDesktopPrompt },
  ];

  const createHubSession = async () => {
    if (isCreatingSession) return null;
    setIsCreatingSession(true);

    try {
      // A draft exists only once the user has opened the picker, so its absence is
      // "not specified" while an empty draft is "start with no extensions".
      const sessionOptions = nextChatExtensionDraft
        ? {
            extensionConfigs: selectNextChatExtensions(extensionsList, nextChatExtensionDraft),
          }
        : { allExtensions: extensionsList };

      // Resolve the effective directory at submit time: the IPC lookup may still
      // be pending when the user submits, and an explicit pick must win.
      const dir = userSelectedWorkingDirRef.current
        ? workingDir
        : await getEffectiveWorkingDir(initialWorkingDir);
      const session = await createSession(dir, sessionOptions);
      setNextChatExtensionDraft(null);
      return session;
    } catch (error) {
      console.error('Failed to create session:', error);
      toastError({ title: "Couldn't start chat", msg: formatAcpError(error) });
      setIsCreatingSession(false);
      return null;
    }
  };

  const handleSubmit = async (input: UserInput) => {
    const { msg: userMessage, images } = input;
    if (!(images.length > 0 || userMessage.trim())) return;

    const draftAtSubmit = draftRef.current;
    const session = await createHubSession();
    if (!session) return;

    window.dispatchEvent(new CustomEvent(AppEvents.SESSION_CREATED));
    window.dispatchEvent(
      new CustomEvent(AppEvents.ADD_ACTIVE_SESSION, {
        detail: { sessionId: session.id, initialMessage: { msg: userMessage, images } },
      })
    );

    // Preserve edits made while the session was being created.
    if (draftRef.current === draftAtSubmit) {
      draftRef.current = '';
    }

    setView('pair', {
      disableAnimation: true,
      resumeSessionId: session.id,
      initialMessage: { msg: userMessage, images },
    });
  };

  const handleStartLiveVoice = async () => {
    if (liveVoice.activeSessionId) {
      setView('pair', { resumeSessionId: liveVoice.activeSessionId });
      return;
    }

    const session = await createHubSession();
    if (!session) return;

    window.dispatchEvent(new CustomEvent(AppEvents.SESSION_CREATED));
    window.dispatchEvent(
      new CustomEvent(AppEvents.ADD_ACTIVE_SESSION, {
        detail: { sessionId: session.id },
      })
    );

    setView('pair', {
      disableAnimation: true,
      resumeSessionId: session.id,
      startLiveVoice: true,
    });
  };

  return (
    <div className="relative flex h-full min-h-0 justify-center overflow-y-auto px-6 py-8">
      <div className="my-auto w-full max-w-2xl">
        {/* hero 组合：鸟形图标与字标按 ~1.3:1 的视觉高度配比，gap 收紧到 12px
            让 lockup 成为一体；问候作为主标题、副标题退到次级，建立清晰的
            排版层级，而不是把两句挤在同一行里。
            -translate-y-1：鸟身在精灵帧内偏下（光学中心低于帧中心 ~1.5px），
            而大写字母的视觉中心在行盒中心上方 ~5px，两相叠加鸟比字母低 ~4px，
            上移一档做光学对齐。 */}
        <div className="hero-enter mb-8 flex flex-col items-center text-center">
          <div className="mb-7 flex items-center justify-center gap-3">
            <CraneAnimated size={56} className="hero-mark dark:brightness-0 dark:invert -translate-y-1" />
            <span className="hero-wordmark text-4xl leading-none">CRANE</span>
          </div>
          <h1 className="text-3xl font-semibold leading-tight tracking-tight text-text-primary">
            {greeting}
          </h1>
          <p className="mt-2 text-sm text-text-secondary">
            {intl.formatMessage(i18n.subtitle)}
          </p>
        </div>

        <ChatInputCard className="mx-auto max-w-2xl">
          <ChatInput
            sessionId={null}
            draftRef={draftRef}
            handleSubmit={handleSubmit}
            chatState={isCreatingSession ? ChatState.LoadingConversation : ChatState.Idle}
            hasActiveRun={false}
            onStop={() => {}}
            initialValue={prefill}
            setView={setView}
            totalTokens={0}
            droppedFiles={[]}
            onFilesProcessed={() => {}}
            messages={[]}
            disableAnimation={false}
            workingDir={workingDir}
            onWorkingDirChange={handleWorkingDirChange}
            inputRef={inputRef}
            nextChatExtensionDraft={draftForMenu}
            onNextChatExtensionDraftChange={handleNextChatExtensionDraftChange}
            liveVoice={{
              availability: isCreatingSession ? null : liveVoiceAvailability,
              phase: 'idle',
              muted: false,
              activeInAnotherSession: liveVoice.activeSessionId !== null,
              start: handleStartLiveVoice,
              stop: liveVoice.stop,
              toggleMute: liveVoice.toggleMute,
            }}
          />
        </ChatInputCard>

        <div className="mt-7">
          <div className="mb-2 px-1 text-xs font-medium text-text-tertiary">
            {intl.formatMessage(i18n.quickStart)}
          </div>
          <div className="grid grid-cols-1 overflow-hidden rounded-lg border border-border-secondary bg-background-primary sm:grid-cols-2">
            {starters.map((starter, index) => (
              <button
                key={starter.title.id}
                type="button"
                disabled={isCreatingSession}
                onClick={() => applyStarter(intl.formatMessage(starter.prompt))}
                className={cn(
                  'group flex items-center gap-3 px-4 py-3 text-left text-sm text-text-secondary transition-colors hover:bg-background-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-info disabled:pointer-events-none disabled:opacity-60',
                  index === 0 && 'border-b border-border-secondary sm:border-r',
                  index === 1 && 'border-b border-border-secondary',
                  index === 2 && 'border-b border-border-secondary sm:border-b-0 sm:border-r'
                )}
              >
                <starter.icon
                  className="size-4 shrink-0 text-text-tertiary transition-colors group-hover:text-text-primary"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">
                  {intl.formatMessage(starter.title)}
                </span>
                <ArrowUpRight
                  className="size-3.5 shrink-0 -translate-x-0.5 translate-y-0.5 opacity-0 transition-all group-hover:translate-x-0 group-hover:translate-y-0 group-hover:opacity-60"
                  aria-hidden="true"
                />
              </button>
            ))}
          </div>
        </div>
      </div>

      {isCreatingSession && (
        <div className="absolute bottom-4 left-4 z-20 pointer-events-none">
          <LoadingGoose chatState={ChatState.LoadingConversation} />
        </div>
      )}
    </div>
  );
}
