import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { ExtensionEntry } from '../../types/extensions';
import MarketplaceView from './MarketplaceView';

const addExtension = vi.fn();
let extensionsList: ExtensionEntry[] = [];

vi.mock('../ConfigContext', () => ({
  useConfig: () => ({ addExtension, extensionsList }),
}));

vi.mock('../../toasts', () => ({
  toastService: { success: vi.fn(), handleError: vi.fn() },
}));

const indexPayload = {
  marketplace: 'crane',
  version: 1,
  updated_at: '2026-12-10',
  extensions: [
    {
      id: 'crane-desktop-ops',
      name: 'crane-desktop-ops',
      version: '0.2.1',
      title: 'Windows 桌面自动化',
      description: '让 agent 看到并操作 Windows 桌面。',
      author: 'Crane Official',
      tags: ['windows', 'uia'],
      type: 'stdio',
      entry: 'extensions/crane-desktop-ops.json',
    },
  ],
};

const detailPayload = {
  ...indexPayload.extensions[0],
  license: 'Apache-2.0',
  repository: 'https://github.com/moponer/Crane/tree/main/extensions/crane-desktop-ops',
  readme: 'https://raw.githubusercontent.com/moponer/Crane/main/extensions/crane-desktop-ops/README.md',
  install: {
    type: 'stdio',
    cmd: 'node',
    args_template: ['${EXTENSION_DIR}\\src\\server.mjs'],
    timeout: 60,
    steps: ['1. clone 仓库', '2. npm install'],
  },
  platforms: ['windows'],
};

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body } as unknown as Response;
}

function mockFetch(overrides: { index?: Response; detail?: Response } = {}) {
  return vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url.endsWith('/index.json')) {
      return overrides.index ?? jsonResponse(indexPayload);
    }
    if (url.includes('crane-desktop-ops.json')) {
      return overrides.detail ?? jsonResponse(detailPayload);
    }
    throw new Error(`unexpected fetch ${url}`);
  });
}

/** 打开安装弹窗并返回弹窗底部按钮区（用 Cancel 按钮定位），避免与卡片上的 Install 按钮重名。 */
async function openInstallModal(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Install' }));
  const cancel = await screen.findByRole('button', { name: 'Cancel' });
  return cancel.parentElement as HTMLElement;
}

describe('MarketplaceView', () => {
  beforeEach(() => {
    extensionsList = [];
    addExtension.mockReset();
    Object.defineProperty(window.navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      configurable: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders a card from the index and the entry detail', async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    expect(await screen.findByText('Windows 桌面自动化')).toBeInTheDocument();
    expect(screen.getByText('v0.2.1')).toBeInTheDocument();
    expect(screen.getByText('Official')).toBeInTheDocument();
    expect(screen.getByText('让 agent 看到并操作 Windows 桌面。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /README/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Install' })).toBeEnabled();
  });

  it('resolves the EXTENSION_DIR placeholder and installs the extension', async () => {
    vi.stubGlobal('fetch', mockFetch());
    const user = userEvent.setup();
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    const modalActions = await openInstallModal(user);
    expect(screen.getByText('Install crane-desktop-ops')).toBeInTheDocument();
    expect(screen.getByText('1. clone 仓库')).toBeInTheDocument();

    const confirm = within(modalActions).getByRole('button', { name: 'Install' });
    expect(confirm).toBeDisabled();

    await user.type(screen.getByLabelText('Extension directory'), 'C:\\ext\\crane-desktop-ops');
    expect(screen.getByText(/src\\server\.mjs/)).toBeInTheDocument();
    expect(within(modalActions).getByRole('button', { name: 'Install' })).toBeEnabled();

    await user.click(within(modalActions).getByRole('button', { name: 'Install' }));

    await waitFor(() => expect(addExtension).toHaveBeenCalledTimes(1));
    expect(addExtension).toHaveBeenCalledWith(
      'crane-desktop-ops',
      expect.objectContaining({
        name: 'crane-desktop-ops',
        type: 'stdio',
        cmd: 'node',
        args: ['C:\\ext\\crane-desktop-ops\\src\\server.mjs'],
        timeout: 60,
      }),
      true
    );
  });

  it('keeps the confirm button disabled until an extension directory is typed', async () => {
    vi.stubGlobal('fetch', mockFetch());
    const user = userEvent.setup();
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    const modalActions = await openInstallModal(user);
    expect(screen.getByText(/\$\{EXTENSION_DIR\}\\src\\server\.mjs/)).toBeInTheDocument();
    expect(within(modalActions).getByRole('button', { name: 'Install' })).toBeDisabled();

    await user.type(screen.getByLabelText('Extension directory'), 'C:\\ext');
    expect(within(modalActions).getByRole('button', { name: 'Install' })).toBeEnabled();
  });

  it('disables install when the extension is already installed', async () => {
    extensionsList = [{ name: 'crane-desktop-ops', enabled: true } as ExtensionEntry];
    vi.stubGlobal('fetch', mockFetch());
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    expect(await screen.findByText('Installed')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Install' })).toBeDisabled();
  });

  it('disables install on an unsupported platform', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({ detail: jsonResponse({ ...detailPayload, platforms: ['darwin'] }) })
    );
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    expect(await screen.findByRole('button', { name: 'Not for this platform' })).toBeDisabled();
  });

  it('shows the error state when the index cannot be loaded', async () => {
    vi.stubGlobal('fetch', mockFetch({ index: jsonResponse({}, false) }));
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    expect(await screen.findByText('Failed to load marketplace')).toBeInTheDocument();
    expect(screen.getByText('HTTP 500')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
  });
});
