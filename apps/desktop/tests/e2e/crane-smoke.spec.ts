import { test, expect } from './fixtures';
import fs from 'node:fs';
import path from 'node:path';

// Local smoke suite. It uses the ambient zh-CN config and an existing session,
// so it is opt-in for manual runs: set CRANE_E2E_SESSION to pick another title.
const SESSION_TITLE = process.env.CRANE_E2E_SESSION ?? '记忆系统进度梳理';

// Read-only smoke test for the features added in the latest batch. It uses the
// ambient user config (zh-CN), so it asserts localized labels.
test('Crane features smoke', async ({ goosePage }) => {
  const page = goosePage;
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.waitForFunction(() => document.getElementById('root')?.children.length, {
    timeout: 45000,
  });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/crane-smoke/01-home.png' });

  // Open an existing session so the mode menu and session-scoped tool list exist
  // without creating new history or calling a provider.
  await page.getByText(SESSION_TITLE, { exact: true }).first().click();
  const modeButton = page.getByTitle('权限模式').first();
  await expect(modeButton).toBeVisible({ timeout: 30000 });
  await expect(modeButton).toContainText(/自主执行|每次询问|智能审批/);
  await page.screenshot({ path: 'test-results/crane-smoke/02-session.png' });

  // Extensions: memory / chatrecall descriptions are localized.
  await page.evaluate(() => {
    window.location.hash = '#/extensions';
  });
  await expect(page.getByText('扩展', { exact: true }).first()).toBeVisible({ timeout: 30000 });
  await expect(page.getByText('在使用过程中让 Crane 逐渐了解你的偏好。')).toBeVisible();
  await page.screenshot({ path: 'test-results/crane-smoke/03-extensions.png', fullPage: true });

  // Permission page: default option is selectable.
  await page.evaluate(() => {
    window.location.hash = '#/permission';
  });
  await expect(page.getByText('权限规则', { exact: true }).first()).toBeVisible({
    timeout: 30000,
  });
  await expect(page.getByText('在使用过程中让 Crane 逐渐了解你的偏好。')).toBeVisible();
  await page.getByText('developer', { exact: true }).first().click();
  const permissionTrigger = page
    .getByRole('button', { name: /默认（跟随模式）|始终允许|每次询问|永不允许/ })
    .first();
  await permissionTrigger.click();
  await expect(page.getByText('默认（跟随模式）').first()).toBeVisible({ timeout: 10000 });
  await page.screenshot({ path: 'test-results/crane-smoke/04-permission.png' });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '取消' }).first().click().catch(() => {});

  // Settings → Chat: no-sandbox warning + mode radio reflects config.
  await page.evaluate(() => {
    window.location.hash = '#/settings';
  });
  await page.waitForSelector('[data-testid="settings-chat-tab"]', { timeout: 30000 });
  await page.click('[data-testid="settings-chat-tab"]');
  const sandboxWarning = page.getByText('Crane 以当前用户权限运行工具');
  await expect(sandboxWarning).toBeVisible();
  const [warningColor, warningBackground] = await sandboxWarning.evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.color, style.backgroundColor];
  });
  expect(warningColor).not.toBe(warningBackground);
  await expect(page.locator('input[name="modes"][value="auto"]')).toBeChecked();
  await page.screenshot({ path: 'test-results/crane-smoke/05-settings-chat.png', fullPage: true });

  // Settings → App: screenshot hide toggle.
  await page.click('[data-testid="settings-app-tab"]');
  await expect(page.getByText('截图时隐藏 Crane')).toBeVisible();
  await page.screenshot({ path: 'test-results/crane-smoke/06-settings-app.png', fullPage: true });

  // Settings → Memory: import button.
  await page.click('[data-testid="settings-memory-tab"]');
  await expect(page.getByRole('button', { name: '导入记忆' })).toBeVisible();
  await page.screenshot({ path: 'test-results/crane-smoke/07-settings-memory.png', fullPage: true });

  if (errors.length > 0) {
    console.log('Renderer console errors:', errors);
  }
  expect(errors.filter((message) => message.includes('cannot contain a nested'))).toEqual([]);
});

test('Memory import merges and can be removed', async ({ goosePage }) => {
  const page = goosePage;
  await page.waitForFunction(() => document.getElementById('root')?.children.length, {
    timeout: 45000,
  });
  await page.waitForTimeout(1500);

  await page.evaluate(() => {
    window.location.hash = '#/settings';
  });
  await page.waitForSelector('[data-testid="settings-memory-tab"]', { timeout: 30000 });
  await page.click('[data-testid="settings-memory-tab"]');

  const fileInput = page.locator('input[type="file"][accept*="json"]');
  const backup = {
    version: 1,
    exportedAt: '2026-12-01T00:00:00.000Z',
    scopes: {
      global: {
        categories: { 'e2e-import-test': '# e2e\ntemporary import test\n' },
        episodes: [],
      },
      local: { categories: {}, episodes: [] },
    },
  };

  await fileInput.setInputFiles({
    name: 'crane-memory-e2e.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(page.getByText('记忆导入完成')).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('e2e-import-test', { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await page.screenshot({ path: 'test-results/crane-smoke/08-memory-import.png', fullPage: true });

  // Invalid backups are rejected without writing anything.
  await fileInput.setInputFiles({
    name: 'broken.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"version":2,"scopes":{}}'),
  });
  await expect(page.getByText('导入失败：文件不是有效的 Crane 记忆备份。')).toBeVisible({
    timeout: 15000,
  });

  // Clean up the imported category so the user config is unchanged.
  await page.getByText('e2e-import-test', { exact: true }).click();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByText('记忆分类已删除')).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('e2e-import-test', { exact: true })).toHaveCount(0);
});

test('Permission default clears an override and restores config', async ({ goosePage }) => {
  const configPath = path.join(
    process.env.APPDATA ?? '',
    'Crane',
    'crane',
    'config',
    'permission.yaml'
  );
  const original = fs.readFileSync(configPath, 'utf8');
  const userSection = (text: string) => {
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((line) => line.trim() === 'user:');
    if (start === -1) return '';
    const section: string[] = [];
    for (let index = start + 1; index < lines.length; index += 1) {
      if (/^[a-z_]+:\s*$/.test(lines[index])) break;
      section.push(lines[index]);
    }
    return section.join('\n');
  };
  const hasShellOverride = (text: string) => /^\s*-\s+shell\s*$/m.test(userSection(text));
  expect(hasShellOverride(original)).toBe(true);

  const page = goosePage;
  try {
    await page.waitForFunction(() => document.getElementById('root')?.children.length, {
      timeout: 45000,
    });
    await page.waitForTimeout(1500);
    // The permission modal lists tools from the active session.
    await page.getByText(SESSION_TITLE, { exact: true }).first().click();
    await expect(page.getByTitle('权限模式').first()).toBeVisible({ timeout: 30000 });
    await page.evaluate(() => {
      window.location.hash = '#/permission';
    });
    await expect(page.getByText('权限规则', { exact: true }).first()).toBeVisible({
      timeout: 30000,
    });
    await page.getByText('developer', { exact: true }).first().click();

    const shellLabel = page.getByText('shell', { exact: true }).first();
    await expect(shellLabel).toBeVisible();
    const shellRow = shellLabel.locator(
      'xpath=ancestor::div[contains(@class,"grid-cols-12")][1]'
    );
    await shellRow.getByRole('button').click();
    await page.getByRole('menuitem', { name: '默认（跟随模式）' }).click();
    await page.getByRole('button', { name: '保存更改' }).click();
    // Let the engine persist permission.yaml before checking it.
    await page.waitForTimeout(1500);

    await expect.poll(() => hasShellOverride(fs.readFileSync(configPath, 'utf8'))).toBe(false);
    await page.screenshot({ path: 'test-results/crane-smoke/09-permission-cleared.png' });
  } finally {
    // The test is the only writer here; put the user's original overrides back.
    fs.writeFileSync(configPath, original);
  }
});

test('Theme tokens render in dark and aura', async ({ goosePage }) => {
  const page = goosePage;
  await page.waitForFunction(() => document.getElementById('root')?.children.length, {
    timeout: 45000,
  });
  await page.waitForTimeout(1500);

  const openSession = async () => {
    await page.getByText(SESSION_TITLE, { exact: true }).first().click();
    await expect(page.getByTitle('权限模式').first()).toBeVisible({ timeout: 30000 });
  };
  const openAppSettings = async () => {
    await page.evaluate(() => {
      window.location.hash = '#/settings';
    });
    await page.waitForSelector('[data-testid="settings-app-tab"]', { timeout: 30000 });
    await page.click('[data-testid="settings-app-tab"]');
  };

  await openSession();
  await page.screenshot({ path: 'test-results/crane-smoke/10-theme-light.png' });

  try {
    await openAppSettings();
    for (const theme of ['dark', 'aura']) {
      await page.click(`[data-testid="${theme}-mode-button"]`);
      await page.waitForTimeout(600);
      await page.evaluate(() => {
        window.location.hash = '#/';
      });
      await openSession();
      await page.screenshot({ path: `test-results/crane-smoke/10-theme-${theme}.png` });

      await openAppSettings();
      await page.screenshot({
        path: `test-results/crane-smoke/11-settings-${theme}.png`,
        fullPage: true,
      });
    }
  } finally {
    // Restore the user's light theme even if a step fails.
    await page.click('[data-testid="light-mode-button"]', { timeout: 3000 }).catch(() => {});
  }
});

test('Screenshot overlay prewarms, shows a frame, and exits on Escape', async ({ goosePage }) => {
  const page = goosePage;
  await page.waitForFunction(() => document.getElementById('root')?.children.length, {
    timeout: 45000,
  });
  // Prewarm runs 1.5s after app ready.
  await page.waitForTimeout(4000);

  const browser = page.context().browser();
  const overlayPages =
    browser
      ?.contexts()
      .flatMap((context) => context.pages())
      .filter((candidate) => candidate.url().includes('#/screenshot')) ?? [];
  expect(overlayPages.length).toBeGreaterThan(0);

  await page.getByRole('button', { name: '截图' }).click();
  await page.waitForTimeout(1200);

  const overlay = overlayPages[0];
  const payload = await overlay.evaluate(() => window.electron.screenshot.getPayload());
  expect(payload).not.toBeNull();
  await overlay.waitForSelector('canvas', { timeout: 15000 });
  await overlay.screenshot({ path: 'test-results/crane-smoke/12-screenshot-overlay.png' });

  await overlay.keyboard.press('Escape');
  await page.waitForTimeout(600);
  const payloadAfterEscape = await overlay.evaluate(() =>
    window.electron.screenshot.getPayload()
  );
  expect(payloadAfterEscape).toBeNull();
});
