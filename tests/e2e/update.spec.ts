import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { E2E_BASE_URL, resetLearningData, uploadDocument } from './support';
import type { InstallUpdateState } from '../../src/main/update-protocol';

const RELEASE = 'https://github.com/EduNovaTeam/AceLearn/releases/tag/v9.9.9';

/**
 * Stand-in for the desktop app's preload bridge (window.deckrush.checkForUpdate): answers with `result` and counts
 * the asks. The real startup check (GitHub request, version comparison, failures) is covered by
 * tests/main/update.test.ts.
 */
async function installUpdateBridge(page: Page, result: { version: string; url: string } | null): Promise<void> {
  await page.addInitScript((answer) => {
    const state = { asks: 0 };
    Object.assign(window, { __updateBridge: state });
    Object.defineProperty(window, 'deckrush', {
      value: {
        async checkForUpdate() {
          state.asks += 1;
          return sessionStorage.getItem('notice-dismissed') ? null : answer;
        },
        async dismissUpdate() { sessionStorage.setItem('notice-dismissed', '1'); },
      },
    });
  }, result);
}

interface BridgeWindow { __updateBridge: { asks: number } }
// The init script above installs __updateBridge before any page script runs.
const asks = (page: Page) => page.evaluate(() => {
  const bridged: BridgeWindow = Object(window);
  return bridged.__updateBridge.asks;
});

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
});

test('a newer release shows in the top right corner of the new-conversation page only, and can be dismissed', async ({ page }) => {
  await installUpdateBridge(page, { version: '9.9.9', url: RELEASE });
  await page.goto('/');

  const notice = page.getByTestId('update-notice');
  await expect(notice).toBeVisible();
  await expect(notice).toHaveText('新版本 v9.9.9 可用');
  const link = page.getByTestId('update-link');
  await expect(link).toHaveAttribute('href', RELEASE);
  await expect(link).toHaveAttribute('target', '_blank');

  // Top right corner of the content area (right of the sidebar), above the upload dialog.
  const box = (await notice.boundingBox())!;
  const area = (await page.locator('.content-region').boundingBox())!;
  const dialog = (await page.locator('.upload-dialog').boundingBox())!;
  expect(area.x + area.width - (box.x + box.width)).toBeLessThan(24);
  expect(box.y - area.y).toBeLessThan(24);
  expect(box.y + box.height).toBeLessThan(dialog.y);

  // Not shown inside a session; back on the new-conversation page it shows again without asking twice.
  await uploadDocument(page, { name: '更新.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Update') });
  await expect(notice).toHaveCount(0);
  await page.getByRole('button', { name: '新建会话' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(notice).toBeVisible();
  expect(await asks(page)).toBe(1);

  // Closing hides it for the rest of this run, including later visits to the page.
  await page.getByTestId('update-close').click();
  await expect(notice).toHaveCount(0);
  await page.getByTestId('session-row').first().click();
  await expect(page).toHaveURL(/\/read\//);
  await page.getByRole('button', { name: '新建会话' }).click();
  await expect(page.locator('.upload-dialog')).toBeVisible();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect.poll(() => asks(page)).toBe(1);
  await expect(notice).toHaveCount(0);
});

test('no notice without a newer release or outside the desktop app', async ({ page }) => {
  await installUpdateBridge(page, null);
  await page.goto('/');
  await expect(page.locator('.upload-dialog')).toBeVisible();
  await expect.poll(() => asks(page)).toBe(1);
  await expect(page.getByTestId('update-notice')).toHaveCount(0);

  // A plain browser (npm run dev) has no bridge at all.
  const plain = await page.context().newPage();
  await plain.goto('/');
  await expect(plain.locator('.upload-dialog')).toBeVisible();
  await expect(plain.getByTestId('update-notice')).toHaveCount(0);
});

interface InstalledUpdateHarness {
  calls: ('download' | 'install')[];
  snapshots: number;
  emit(state: Omit<InstallUpdateState, 'revision'>): void;
}
interface InstalledBridgeWindow { __installedUpdate: InstalledUpdateHarness }

/** Test-only preload stand-in. No production override or renderer-supplied executable path is involved. */
async function installedUpdateBridge(page: Page, installFailures = 0): Promise<void> {
  await page.addInitScript(({ failures, release }) => {
    // Only this test bridge uses tab storage to simulate process memory across reader reloads.
    let state: InstallUpdateState = {
      revision: 1, status: sessionStorage.getItem('update-dismissed') ? 'dismissed' : 'available', version: '9.9.9',
    };
    const listeners = new Set<(state: InstallUpdateState) => void>();
    let remainingFailures = failures;
    const harness: InstalledUpdateHarness = {
      calls: [],
      snapshots: 0,
      emit(next) {
        state = { version: '9.9.9', ...next, revision: state.revision + 1 };
        for (const listener of listeners) listener(state);
      },
    };
    Object.assign(window, { __installedUpdate: harness });
    Object.defineProperty(window, 'deckrush', {
      value: {
        async checkForUpdate() { return state.status === 'dismissed' ? null : { version: '9.9.9', url: release, installable: true }; },
        async getUpdateState() { harness.snapshots += 1; return state; },
        async dismissUpdate() {
          sessionStorage.setItem('update-dismissed', '1');
          harness.emit({ status: 'dismissed' });
        },
        onUpdateState(listener: (state: InstallUpdateState) => void) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
        async downloadUpdate() {
          harness.calls.push('download');
          harness.emit({ status: 'downloading', percent: 0 });
        },
        async installUpdate() {
          harness.calls.push('install');
          if (remainingFailures > 0) {
            remainingFailures -= 1;
            harness.emit({ status: 'error', error: 'install' });
            throw new Error('Installer unavailable');
          }
          harness.emit({ status: 'installing' });
        },
      },
    });
  }, { failures: installFailures, release: RELEASE });
}

const updateCalls = (page: Page) => page.evaluate(() => {
  const bridged: InstalledBridgeWindow = Object(window);
  return bridged.__installedUpdate.calls;
});

const pushUpdate = (page: Page, state: Omit<InstallUpdateState, 'revision'>) => page.evaluate(next => {
  const bridged: InstalledBridgeWindow = Object(window);
  bridged.__installedUpdate.emit(next);
}, state);

for (const phase of ['offer', 'download', 'install'] as const) {
  test(`NSIS ignores the fading ${phase} action after dismissing the update`, async ({ page }) => {
    await installedUpdateBridge(page);
    await page.goto('/');
    await expect(page.getByTestId('update-start')).toBeVisible();
    if (phase !== 'offer') await pushUpdate(page, { status: 'error', error: phase });
    const action = page.getByTestId(phase === 'offer' ? 'update-start' : 'update-retry');
    await expect(action).toBeEnabled();
    // Keep both clicks in the same animation frame; locator.click() would wait for a stable button.
    const duringLeave = await action.evaluate(async button => {
      const later = document.querySelector<HTMLElement>('[data-testid="update-later"]')!;
      later.click();
      await Promise.resolve();
      const fading = button.isConnected && !!button.closest('.app-modal-fade-leave-active');
      (button as HTMLElement).click();
      return fading;
    });
    expect(duringLeave).toBe(true);
    await expect(page.getByTestId('update-dialog')).toHaveCount(0);
    expect(await updateCalls(page)).toEqual([]);
  });
}

test('NSIS offers an update globally; later downloads nothing and suppresses the legacy notice', async ({ page }) => {
  await installedUpdateBridge(page);
  await page.goto('/');
  await expect(page.getByTestId('update-dialog')).toBeVisible();
  await expect(page.getByTestId('update-start')).toHaveText('更新版本');
  await expect(page.getByTestId('update-later')).toHaveText('稍后提醒');
  await expect(page.getByTestId('update-notice')).toHaveCount(0);
  await page.getByTestId('update-later').click();
  await expect(page.getByTestId('update-dialog')).toHaveCount(0);
  await pushUpdate(page, { status: 'available' });
  await expect(page.getByTestId('update-dialog')).toHaveCount(0);
  expect(await updateCalls(page)).toEqual([]);
  await page.reload();
  await expect.poll(() => page.evaluate(() => {
    const bridged: InstalledBridgeWindow = Object(window);
    return bridged.__installedUpdate.snapshots;
  })).toBe(1);
  await expect(page.getByTestId('update-dialog')).toHaveCount(0);
  await expect(page.getByTestId('update-notice')).toHaveCount(0);
  expect(await updateCalls(page)).toEqual([]);
});

test('NSIS displays real progress and never installs before the downloaded event', async ({ page }) => {
  await installedUpdateBridge(page);
  await page.goto('/');
  await page.getByTestId('update-start').click();
  await pushUpdate(page, { status: 'downloading', percent: 42.4 });
  await expect(page.getByTestId('update-progress')).toContainText('42%');
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42.4');
  expect(await updateCalls(page)).toEqual(['download']);
  await pushUpdate(page, { status: 'downloaded' });
  await expect.poll(() => updateCalls(page)).toEqual(['download', 'install']);
  await expect(page.getByTestId('update-installing')).toContainText('正在打开安装程序');
  await expect(page.getByTestId('update-dialog')).not.toContainText('更新完成');
});

test('NSIS download failure retries downloading; installer failure retries without downloading again', async ({ page }) => {
  await installedUpdateBridge(page, 1);
  await page.goto('/');
  await page.getByTestId('update-start').click();
  await pushUpdate(page, { status: 'error', error: 'download' });
  await expect(page.getByTestId('update-error')).toContainText('下载更新失败');
  await page.getByTestId('update-retry').click();
  await expect.poll(() => updateCalls(page)).toEqual(['download', 'download']);
  await pushUpdate(page, { status: 'downloaded' });
  await expect(page.getByTestId('update-error')).toContainText('无法开始安装');
  await page.getByTestId('update-retry').click();
  await expect.poll(() => updateCalls(page)).toEqual(['download', 'download', 'install', 'install']);
  await expect(page.getByTestId('update-installing')).toBeVisible();
});

test('the startup update dialog coexists with the restored session and installation failure unlocks it', async ({ page }) => {
  const settings = await page.request.put('/api/settings', {
    headers: { Origin: E2E_BASE_URL },
    data: { reading: { restoreLastSession: true } },
  });
  expect(settings.ok()).toBe(true);
  await page.goto('/');
  await uploadDocument(page, { name: '继续学习.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Keep learning') });
  const sessionPath = new URL(page.url()).pathname;
  const sessionId = sessionPath.split('/').at(-1);
  const lastSession = async () => (await (await page.request.get('/api/learning/state')).json()).settings.lastSessionId;
  await expect.poll(lastSession).toBe(sessionId);

  await installedUpdateBridge(page, 1);
  await page.goto('/');
  await expect(page).toHaveURL(new RegExp(sessionPath + '$'));
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('update-dialog')).toBeVisible();
  await page.getByTestId('update-start').click();
  await pushUpdate(page, { status: 'downloaded' });
  await expect(page.getByTestId('update-error')).toContainText('无法开始安装');
  expect(await lastSession()).toBe(sessionId);
  await expect(page).toHaveURL(new RegExp(sessionPath + '$'));
  await page.getByTestId('update-later').click();
  await page.getByRole('button', { name: '新建会话' }).click();
  await expect(page.locator('.upload-dialog')).toBeVisible();
  await expect(page.getByTestId('document-preview')).toHaveCount(0);
  await page.getByTestId('session-row').first().click();
  await expect(page).toHaveURL(new RegExp(sessionPath + '$'));
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('update-dialog')).toHaveCount(0);
});
