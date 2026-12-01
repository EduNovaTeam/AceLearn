import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { resetLearningData, uploadDocument } from './support';

const RELEASE = 'https://github.com/EduNovaTeam/DeckRush/releases/tag/v9.9.9';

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
      value: { async checkForUpdate() { state.asks += 1; return answer; } },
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
