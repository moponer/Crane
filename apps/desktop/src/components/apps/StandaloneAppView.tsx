import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import McpAppRenderer from '../McpApps/McpAppRenderer';
import { listMcpApps } from '../../acp/mcp-apps';
import { acpCloseSession, acpNewSession, acpSetSessionMode } from '../../acp/sessions';
import { formatAppName } from '../../utils/conversionUtils';
import { errorMessage } from '../../utils/conversionUtils';
import { defineMessages, useIntl } from '../../i18n';
import { appHasOwnTitleBar, useAppWindowTitleBarMode } from './appWindowTitleBarMode';

const i18n = defineMessages({
  failedToLoad: {
    id: 'standaloneAppView.failedToLoad',
    defaultMessage: 'Failed to Load App',
  },
  initializing: {
    id: 'standaloneAppView.initializing',
    defaultMessage: 'Initializing app...',
  },
  missingParams: {
    id: 'standaloneAppView.missingParams',
    defaultMessage: 'Missing required parameters',
  },
});

export default function StandaloneAppView() {
  const intl = useIntl();
  const { setMode: setTitleBarMode } = useAppWindowTitleBarMode();
  const [searchParams] = useSearchParams();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [cachedHtml, setCachedHtml] = useState<string | null>(null);
  const [splash, setSplash] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const resourceUri = searchParams.get('resourceUri');
  const extensionName = searchParams.get('extensionName');
  const appName = searchParams.get('appName');
  const workingDir = searchParams.get('workingDir');

  useEffect(() => {
    async function loadCachedHtml() {
      if (
        !resourceUri ||
        !extensionName ||
        resourceUri === 'undefined' ||
        extensionName === 'undefined'
      ) {
        setError(intl.formatMessage(i18n.missingParams));
        setLoading(false);
        return;
      }

      try {
        const apps = await listMcpApps();
        const cachedApp = apps.find(
          (app) => app.uri === resourceUri && app.mcpServers?.includes(extensionName)
        );

        if (cachedApp?.text) {
          setCachedHtml(cachedApp.text);
        }
        const cachedSplash = cachedApp?._meta?.ui?.splash;
        if (typeof cachedSplash === 'string' && cachedSplash.trim()) {
          setSplash(cachedSplash);
        }
      } catch (err) {
        console.warn('Failed to load cached HTML:', err);
      }
    }

    loadCachedHtml();
  }, [resourceUri, extensionName, intl]);

  // 应用 UI 自带 data-crane-titlebar 时窗口只留细窗控条；没有时窗口自绘标题栏。
  useEffect(() => {
    setTitleBarMode(appHasOwnTitleBar(cachedHtml) ? 'app' : 'host');
  }, [cachedHtml, setTitleBarMode]);

  useEffect(() => {
    async function initSession() {
      if (!resourceUri || !extensionName || !workingDir) {
        return;
      }

      try {
        // This view names no extension set, so the backend uses the configured one.
        const { sessionId: sid } = await acpNewSession(workingDir, undefined);
        // Panel tools are called by the user inside the app UI, and the engine only
        // serves app tool calls to auto-mode sessions.
        await acpSetSessionMode(sid, 'auto').catch((err: unknown) => {
          console.warn('Failed to switch app session to auto mode:', err);
        });
        setSessionId(sid);
        // Listing with a session refreshes the engine's on-disk app cache, which is
        // all the Apps view can read when no chat session is open.
        void listMcpApps(sid).catch((err: unknown) => {
          console.warn('Failed to refresh app cache:', err);
        });
        setLoading(false);
      } catch (err) {
        console.error('Failed to initialize session:', err);
        setError(errorMessage(err, 'Failed to initialize session'));
        setLoading(false);
      }
    }

    initSession();
  }, [resourceUri, extensionName, workingDir]);

  useEffect(() => {
    if (appName) {
      document.title = formatAppName(appName);
    }
  }, [appName]);

  // Cleanup session when component unmounts
  useEffect(() => {
    return () => {
      if (sessionId) {
        acpCloseSession(sessionId).catch((err: unknown) => {
          console.warn('Failed to stop agent on unmount:', err);
        });
      }
    };
  }, [sessionId]);

  if (error) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'column',
          gap: '16px',
          padding: '24px',
        }}
      >
        <h2 style={{ color: 'var(--text-error, #ef4444)' }}>
          {intl.formatMessage(i18n.failedToLoad)}
        </h2>
        <p style={{ color: 'var(--color-text-secondary, #6b7280)' }}>{error}</p>
      </div>
    );
  }

  if (loading || !sessionId) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {splash ? (
          <img
            src={splash}
            alt={appName ?? ''}
            style={{ maxHeight: '7rem', maxWidth: '60%', objectFit: 'contain' }}
            className="animate-pulse"
          />
        ) : (
          <p style={{ color: 'var(--color-text-secondary, #6b7280)' }}>
            {intl.formatMessage(i18n.initializing)}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="absolute inset-0 overflow-hidden">
      <McpAppRenderer
        resourceUri={resourceUri!}
        extensionName={extensionName!}
        sessionId={sessionId}
        displayMode="standalone"
        cachedHtml={cachedHtml || undefined}
        initialSplash={splash ?? undefined}
      />
    </div>
  );
}
