import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlTestWrapper } from '../../i18n/test-utils';
import type { ExtensionEntry } from '../../types/extensions';
import MarketplaceView, { resetMarketplaceDetailCacheForTests } from './MarketplaceView';

const addExtension = vi.fn();
const setExtensionEnabled = vi.fn();
const marketplaceInstall = vi.fn();
const marketplaceInstallDir = vi.fn();
const handleError = vi.fn();
let extensionsList: ExtensionEntry[] = [];

vi.mock('../ConfigContext', () => ({
  useConfig: () => ({ addExtension, extensionsList, setExtensionEnabled }),
}));

vi.mock('../../toasts', () => ({
  toastService: { success: vi.fn(), handleError: (...args: unknown[]) => handleError(...args) },
}));

const INSTALL_ROOT = 'C:\\Users\\tester\\AppData\\Roaming\\Crane\\crane\\extensions';
const INSTALLED_DIR = `${INSTALL_ROOT}/crane-desktop-ops@0.2.1`;

const indexPayload = {
  marketplace: 'crane',
  version: 4,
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

const detailBase = {
  ...indexPayload.extensions[0],
  license: 'Apache-2.0',
  repository: 'https://github.com/moponer/Crane/tree/main/extensions/crane-desktop-ops',
  readme: 'https://raw.githubusercontent.com/moponer/Crane/main/extensions/crane-desktop-ops/README.md',
  platforms: ['windows'],
};

/** 一键安装条目：带 files 清单，不再需要用户手填目录。 */
const oneClickDetail = {
  ...detailBase,
  install: {
    type: 'stdio',
    cmd: 'node',
    args_template: ['${EXTENSION_DIR}/src/server.mjs'],
    timeout: 60,
    files: [
      { path: 'src/server.mjs', url: 'https://raw.githubusercontent.com/x/src/server.mjs' },
      { path: 'package.json', url: 'https://raw.githubusercontent.com/x/package.json' },
    ],
    install_deps: true,
  },
};

/** 旧条目：只有手工步骤，保留兜底的填目录流程。 */
const legacyDetail = {
  ...detailBase,
  install: {
    type: 'stdio',
    cmd: 'node',
    args_template: ['${EXTENSION_DIR}\\src\\server.mjs'],
    timeout: 60,
    steps: ['1. clone 仓库', '2. npm install'],
  },
};

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body } as unknown as Response;
}

const marketplaceIndex = vi.fn();

function mockFetch(detail: unknown) {
  return vi.fn(async (input: string | URL) => {
    const url = String(input);
    // 详情走一方可信 origin 下的 extensions/<id>/<version>（经 fetch 兜底通道）。
    if (url.includes('crane-desktop-ops')) {
      return jsonResponse(detail);
    }
    throw new Error(`unexpected fetch ${url}`);
  });
}

function stubElectronBridge() {
  // 全局 setup.ts 已经定义了不可重定义的 window.electron，这里只补市场通道。
  const bridge = window.electron as unknown as Record<string, unknown>;
  bridge.marketplaceInstall = marketplaceInstall;
  bridge.marketplaceInstallDir = marketplaceInstallDir;
  bridge.marketplaceIndex = marketplaceIndex;
}

/** 打开安装弹窗并返回底部按钮区（用 Cancel 定位，避免与卡片上的 Install 重名）。 */
async function openInstallModal(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Install' }));
  const cancel = await screen.findByRole('button', { name: 'Cancel' });
  return cancel.parentElement as HTMLElement;
}

describe('MarketplaceView', () => {
  beforeEach(() => {
    resetMarketplaceDetailCacheForTests();
    extensionsList = [];
    addExtension.mockReset();
    setExtensionEnabled.mockReset();
    handleError.mockReset();
    marketplaceInstall.mockReset();
    marketplaceInstallDir.mockReset();
    marketplaceIndex.mockReset();
    marketplaceIndex.mockResolvedValue({
      index: indexPayload,
      stale: false,
      revoked: [],
      baseUrl: 'https://cloud.example.com',
    });
    marketplaceInstall.mockResolvedValue({
      dir: INSTALLED_DIR,
      fileCount: 2,
      depsInstalled: true,
    });
    marketplaceInstallDir.mockResolvedValue(INSTALL_ROOT);
    Object.defineProperty(window.navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      configurable: true,
    });
    stubElectronBridge();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    const bridge = window.electron as unknown as Record<string, unknown>;
    delete bridge.marketplaceInstall;
    delete bridge.marketplaceInstallDir;
    delete bridge.marketplaceIndex;
  });

  it('renders a card from the index and the entry detail', async () => {
    vi.stubGlobal('fetch', mockFetch(oneClickDetail));
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    expect(await screen.findByText('Windows 桌面自动化')).toBeInTheDocument();
    expect(screen.getByText('v0.2.1')).toBeInTheDocument();
    expect(screen.getByText('Official')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /README/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Install' })).toBeEnabled();
  });

  it('installs in one click without asking for a directory', async () => {
    vi.stubGlobal('fetch', mockFetch(oneClickDetail));
    const user = userEvent.setup();
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    const modalActions = await openInstallModal(user);
    expect(screen.getByText('Install crane-desktop-ops')).toBeInTheDocument();
    expect(screen.queryByLabelText('Extension directory')).not.toBeInTheDocument();
    expect(screen.getByText('Install location')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText(INSTALLED_DIR).length).toBeGreaterThan(0));

    const confirm = within(modalActions).getByRole('button', { name: 'Install' });
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    await waitFor(() => expect(addExtension).toHaveBeenCalledTimes(1));
    expect(marketplaceInstall).toHaveBeenCalledWith({
      id: 'crane-desktop-ops',
      version: '0.2.1',
      files: oneClickDetail.install.files,
      installDeps: true,
    });
    expect(addExtension).toHaveBeenCalledWith(
      'crane-desktop-ops',
      expect.objectContaining({
        name: 'crane-desktop-ops',
        type: 'stdio',
        cmd: 'node',
        args: [`${INSTALLED_DIR}/src/server.mjs`],
        timeout: 60,
      }),
      true
    );
  });

  it('surfaces install failures and keeps the extension unregistered', async () => {
    marketplaceInstall.mockRejectedValue(new Error('npm install failed (exit 1)'));
    vi.stubGlobal('fetch', mockFetch(oneClickDetail));
    const user = userEvent.setup();
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    const modalActions = await openInstallModal(user);
    await user.click(within(modalActions).getByRole('button', { name: 'Install' }));

    await waitFor(() => expect(handleError).toHaveBeenCalledTimes(1));
    expect(handleError).toHaveBeenCalledWith(
      'Install failed',
      'npm install failed (exit 1)'
    );
    expect(addExtension).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('falls back to the manual directory flow for entries without files', async () => {
    vi.stubGlobal('fetch', mockFetch(legacyDetail));
    const user = userEvent.setup();
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    const modalActions = await openInstallModal(user);
    expect(screen.getByText('1. clone 仓库')).toBeInTheDocument();
    expect(screen.getByText(/\$\{EXTENSION_DIR\}\\src\\server\.mjs/)).toBeInTheDocument();
    expect(within(modalActions).getByRole('button', { name: 'Install' })).toBeDisabled();

    await user.type(screen.getByLabelText('Extension directory'), 'C:\\ext');
    expect(within(modalActions).getByRole('button', { name: 'Install' })).toBeEnabled();
    await user.click(within(modalActions).getByRole('button', { name: 'Install' }));

    await waitFor(() => expect(addExtension).toHaveBeenCalledTimes(1));
    expect(marketplaceInstall).not.toHaveBeenCalled();
    expect(addExtension).toHaveBeenCalledWith(
      'crane-desktop-ops',
      expect.objectContaining({ args: ['C:\\ext\\src\\server.mjs'] }),
      true
    );
  });

  it('disables install when the extension is already installed', async () => {
    extensionsList = [{ name: 'crane-desktop-ops', enabled: true } as ExtensionEntry];
    vi.stubGlobal('fetch', mockFetch(oneClickDetail));
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    expect(await screen.findAllByText('Installed')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Installed' })).toBeDisabled();
  });

  it('offers an update when the installed version is behind the index', async () => {
    extensionsList = [
      {
        name: 'crane-desktop-ops',
        enabled: true,
        type: 'stdio',
        cmd: 'node',
        args: [`${INSTALL_ROOT}/crane-desktop-ops@0.1.0/src/server.mjs`],
      } as ExtensionEntry,
    ];
    vi.stubGlobal('fetch', mockFetch(oneClickDetail));
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    expect(await screen.findByText('Installed 0.1.0')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Update' })).toBeEnabled();
  });

  it('disables install on an unsupported platform', async () => {
    vi.stubGlobal('fetch', mockFetch({ ...oneClickDetail, platforms: ['darwin'] }));
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    expect(await screen.findByRole('button', { name: 'Not for this platform' })).toBeDisabled();
  });

  it('shows the error state when the index cannot be loaded', async () => {
    marketplaceIndex.mockRejectedValue(new Error('HTTP 500'));
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    expect(await screen.findByText('Failed to load marketplace')).toBeInTheDocument();
    expect(screen.getByText('HTTP 500')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
  });

  it('disables the local copy and blocks reinstall when the version is revoked', async () => {
    extensionsList = [{ name: 'crane-desktop-ops', enabled: true } as ExtensionEntry];
    marketplaceIndex.mockResolvedValue({
      index: indexPayload,
      stale: false,
      revoked: [{ id: 'crane-desktop-ops', version: '0.2.1' }],
      baseUrl: 'https://cloud.example.com',
    });
    vi.stubGlobal('fetch', mockFetch(oneClickDetail));
    render(<MarketplaceView />, { wrapper: IntlTestWrapper });

    expect(await screen.findAllByText('Taken down')).toHaveLength(2);
    await waitFor(() =>
      expect(setExtensionEnabled).toHaveBeenCalledWith('crane-desktop-ops', false)
    );
    expect(screen.getByRole('button', { name: 'Taken down' })).toBeDisabled();
  });
});
