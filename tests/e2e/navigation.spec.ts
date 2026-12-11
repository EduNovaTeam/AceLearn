import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { resetLearningData, sessionRow, uploadDocument } from './support';

async function settings(page: Page) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByTestId('settings-tab-personalization').click();
}

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
  await page.goto('/');
});

test('left and top tabs keep actions at opposite ends, reorder persistently and reveal without resizing content', async ({ page }) => {
  for (const name of ['Alpha.pdf', 'Beta.pdf', 'Gamma.pdf']) {
    if (!page.url().endsWith('/')) {
      await page.getByRole('button', { name: '新建会话', exact: true }).click();
      await expect(page.getByTestId('upload-dragger')).toBeVisible();
    }
    await uploadDocument(page, { name, mimeType: 'application/pdf', buffer: await lesson(false, name) });
  }
  const create = page.getByRole('button', { name: '新建会话', exact: true });
  const search = page.getByTestId('sidebar-search');
  const gear = page.getByTestId('sidebar-settings');
  const first = sessionRow(page, 'Alpha.pdf');
  const savedPinned = async () => (await (await page.request.get('/api/learning/state')).json()).settings.sidebarPinned;
  await expect(page.getByTestId('sidebar-autohide')).toHaveCount(0);
  await page.keyboard.press('Control+b');
  await expect(page.getByTestId('sidebar-slot')).toHaveCSS('width', '240px');
  expect(await savedPinned()).toBe(true);
  expect((await create.boundingBox())!.y).toBeLessThan((await first.boundingBox())!.y);
  expect((await search.boundingBox())!.y).toBeLessThan((await first.boundingBox())!.y);
  expect((await gear.boundingBox())!.y).toBeGreaterThan((await sessionRow(page, 'Gamma.pdf').boundingBox())!.y);
  await page.screenshot({ path: 'test-results/navigation-left.png', fullPage: true });

  await settings(page);
  await page.getByTestId('settings-navigation-position').click();
  await page.getByText('顶部栏', { exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sidebar-slot')).toHaveCSS('height', '52px');
  await expect(page.getByTestId('sidebar-autohide')).toHaveCount(0);
  expect((await page.locator('.brand-logo').boundingBox())!.x).toBeLessThan((await create.boundingBox())!.x);
  expect((await create.boundingBox())!.x).toBeLessThan((await first.boundingBox())!.x);
  expect((await search.boundingBox())!.x).toBeLessThan((await first.boundingBox())!.x);
  expect((await gear.boundingBox())!.x).toBeGreaterThan((await sessionRow(page, 'Gamma.pdf').boundingBox())!.x);
  await sessionRow(page, 'Gamma.pdf').dragTo(first, { targetPosition: { x: 3, y: 12 } });
  await expect.poll(async () => (await (await page.request.get('/api/learning/sessions')).json()).sessions.map((item: { title: string }) => item.title))
    .toEqual(['Gamma.pdf', 'Alpha.pdf', 'Beta.pdf']);
  await page.reload();
  await expect(page.getByTestId('sidebar-slot')).toHaveCSS('height', '52px');
  await expect(page.getByTestId('session-row').first()).toContainText('Gamma.pdf');
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await page.screenshot({ path: 'test-results/navigation-top.png', fullPage: true });

  await settings(page);
  await expect(page.getByRole('switch', { name: '隐藏工具栏', exact: true })).toBeVisible();
  await page.getByTestId('settings-navigation-autoHide').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings-tab-personalization')).toBeHidden();
  await page.mouse.move(700, 400);
  await expect(page.getByTestId('sidebar-slot')).toHaveCSS('height', '0px');
  await expect.poll(async () => Math.round((await page.locator('aside.sidebar').boundingBox())!.y)).toBe(-52);
  const content = page.locator('.content-region');
  const before = await content.boundingBox();
  await page.mouse.move(600, 1);
  await expect.poll(async () => Math.round((await page.locator('aside.sidebar').boundingBox())!.y)).toBeGreaterThanOrEqual(0);
  expect(await content.boundingBox()).toEqual(before);
  await page.screenshot({ path: 'test-results/navigation-floating.png', fullPage: true });
  await page.mouse.move(700, 400);
  await expect.poll(async () => (await page.locator('aside.sidebar').boundingBox())!.y).toBeLessThan(0);
  await page.keyboard.press('Control+b');
  await expect(create).toBeFocused();
  expect(await content.boundingBox()).toEqual(before);
  expect(await savedPinned()).toBe(false);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await page.locator('aside.sidebar').boundingBox())!.y).toBeLessThan(0);
});

test('closing the active unused tab selects its neighbour and closing the last returns to upload', async ({ page }) => {
  await uploadDocument(page, { name: 'Alpha.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Alpha') });
  const alpha = page.url();
  await page.getByRole('button', { name: '新建会话', exact: true }).click();
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
  await uploadDocument(page, { name: 'Beta.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Beta') });
  await sessionRow(page, 'Beta.pdf').getByTestId('session-close').click();
  await expect(page).toHaveURL(alpha);
  await expect(sessionRow(page, 'Alpha.pdf')).toHaveClass(/active/);
  await sessionRow(page, 'Alpha.pdf').getByTestId('session-close').click();
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
  await expect(page.getByTestId('session-row')).toHaveCount(0);
});
