import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';
import StandaloneAppView from './StandaloneAppView';
import { AppWindowTitleBarModeContext } from './appWindowTitleBarMode';

const acpNewSession = vi.fn();
const acpSetSessionMode = vi.fn();
const acpCloseSession = vi.fn();
const listMcpApps = vi.fn();

vi.mock('../../acp/sessions', () => ({
  acpNewSession: (...args: unknown[]) => acpNewSession(...args),
  acpSetSessionMode: (...args: unknown[]) => acpSetSessionMode(...args),
  acpCloseSession: (...args: unknown[]) => acpCloseSession(...args),
}));

vi.mock('../../acp/mcp-apps', () => ({
  listMcpApps: (...args: unknown[]) => listMcpApps(...args),
}));

vi.mock('../McpApps/McpAppRenderer', () => ({
  default: ({ sessionId }: { sessionId: string | null }) => (
    <div data-testid="renderer">{sessionId ?? 'no-session'}</div>
  ),
}));

function renderView(setTitleBarMode = vi.fn()) {
  return render(
    <AppWindowTitleBarModeContext.Provider value={{ mode: 'host', setMode: setTitleBarMode }}>
      <MemoryRouter
        initialEntries={[
          '/standalone-app?resourceUri=ui%3A%2F%2Fcrane-notify%2Fsettings&extensionName=crane-notify&appName=settings&workingDir=C%3A%5Cwork',
        ]}
      >
        <StandaloneAppView />
      </MemoryRouter>
    </AppWindowTitleBarModeContext.Provider>,
    { wrapper: IntlTestWrapper }
  );
}

describe('StandaloneAppView', () => {
  beforeEach(() => {
    acpNewSession.mockReset();
    acpSetSessionMode.mockReset();
    acpCloseSession.mockReset();
    listMcpApps.mockReset();
    acpNewSession.mockResolvedValue({ sessionId: 'session-1' });
    acpSetSessionMode.mockResolvedValue(undefined);
    acpCloseSession.mockResolvedValue(undefined);
    listMcpApps.mockResolvedValue([]);
  });

  it('switches the app session to auto mode so panel tools are allowed', async () => {
    renderView();

    await waitFor(() => expect(acpSetSessionMode).toHaveBeenCalledWith('session-1', 'auto'));
    expect(acpNewSession).toHaveBeenCalledWith('C:\\work', undefined);
    expect(await screen.findByTestId('renderer')).toHaveTextContent('session-1');
  });

  it('warms the app cache so the Apps view lists the panel without a chat', async () => {
    listMcpApps.mockImplementation(async (sessionId?: string) =>
      sessionId ? [{ uri: 'ui://crane-notify/settings', name: 'settings' }] : []
    );

    renderView();

    await waitFor(() => expect(listMcpApps).toHaveBeenCalledWith('session-1'));
  });

  it('waits for the session before mounting the panel so early tool calls do not fail', async () => {
    let resolveSession: (value: { sessionId: string }) => void = () => {};
    acpNewSession.mockReturnValue(
      new Promise<{ sessionId: string }>((resolve) => {
        resolveSession = resolve;
      })
    );
    listMcpApps.mockImplementation(async (sessionId?: string) =>
      sessionId
        ? []
        : [
            {
              uri: 'ui://crane-notify/settings',
              name: 'settings',
              mcpServers: ['crane-notify'],
              text: '<html></html>',
            },
          ]
    );

    renderView();

    expect(await screen.findByText('Initializing app...')).toBeInTheDocument();
    expect(screen.queryByTestId('renderer')).toBeNull();

    resolveSession({ sessionId: 'session-1' });

    expect(await screen.findByTestId('renderer')).toHaveTextContent('session-1');
  });

  it('shows the app-declared splash while initializing', async () => {
    let resolveSession: (value: { sessionId: string }) => void = () => {};
    acpNewSession.mockReturnValue(
      new Promise<{ sessionId: string }>((resolve) => {
        resolveSession = resolve;
      })
    );
    const splash = 'data:image/png;base64,iVBORw0KGgo=';
    listMcpApps.mockImplementation(async (sessionId?: string) =>
      sessionId
        ? []
        : [
            {
              uri: 'ui://crane-notify/settings',
              name: 'settings',
              mcpServers: ['crane-notify'],
              text: '<html></html>',
              _meta: { ui: { splash } },
            },
          ]
    );

    renderView();

    const img = await screen.findByRole('img');
    expect(img).toHaveAttribute('src', splash);
    expect(screen.queryByText('Initializing app...')).toBeNull();

    resolveSession({ sessionId: 'session-1' });
    expect(await screen.findByTestId('renderer')).toBeInTheDocument();
  });

  it('uses the host title bar when the app html has no data-crane-titlebar', async () => {
    const setTitleBarMode = vi.fn();
    listMcpApps.mockImplementation(async (sessionId?: string) =>
      sessionId
        ? []
        : [
            {
              uri: 'ui://crane-notify/settings',
              name: 'settings',
              mcpServers: ['crane-notify'],
              text: '<html><body>no title bar</body></html>',
            },
          ]
    );

    renderView(setTitleBarMode);

    await waitFor(() => expect(setTitleBarMode).toHaveBeenCalledWith('host'));
  });

  it('keeps the thin bar when the app html brings its own data-crane-titlebar', async () => {
    const setTitleBarMode = vi.fn();
    listMcpApps.mockImplementation(async (sessionId?: string) =>
      sessionId
        ? []
        : [
            {
              uri: 'ui://crane-notify/settings',
              name: 'settings',
              mcpServers: ['crane-notify'],
              text: '<header data-crane-titlebar>settings</header>',
            },
          ]
    );

    renderView(setTitleBarMode);

    await waitFor(() => expect(setTitleBarMode).toHaveBeenCalledWith('app'));
  });
});
