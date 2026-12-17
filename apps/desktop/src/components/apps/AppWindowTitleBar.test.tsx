import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';
import { AppWindowTitleBar } from './AppWindowTitleBar';
import { AppWindowTitleBarModeContext, appHasOwnTitleBar } from './appWindowTitleBarMode';

const windowControls = {
  minimize: vi.fn(),
  maximizeToggle: vi.fn(),
  close: vi.fn(),
};

function renderTitleBar(mode: 'host' | 'app', appName = 'format-converter') {
  return render(
    <AppWindowTitleBarModeContext.Provider value={{ mode, setMode: () => undefined }}>
      <MemoryRouter initialEntries={[`/standalone-app?appName=${appName}`]}>
        <AppWindowTitleBar />
      </MemoryRouter>
    </AppWindowTitleBarModeContext.Provider>,
    { wrapper: IntlTestWrapper }
  );
}

describe('AppWindowTitleBar', () => {
  beforeEach(() => {
    (window as unknown as { electron: unknown }).electron = { windowControls };
  });

  it('draws the app name in the host title bar when the app has none', () => {
    renderTitleBar('host');

    expect(screen.getByText('Format Converter')).toBeInTheDocument();
    expect(screen.getByLabelText('Minimize')).toBeInTheDocument();
  });

  it('hides the app name in the thin bar when the app brings its own title bar', () => {
    renderTitleBar('app');

    expect(screen.queryByText('Format Converter')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Close')).toBeInTheDocument();
  });

  it('detects the data-crane-titlebar marker in app html', () => {
    expect(appHasOwnTitleBar('<header data-crane-titlebar>App</header>')).toBe(true);
    expect(appHasOwnTitleBar('<html><body>no title bar</body></html>')).toBe(false);
    expect(appHasOwnTitleBar(null)).toBe(false);
  });
});
