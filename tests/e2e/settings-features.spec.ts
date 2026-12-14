import { expect, test } from '@playwright/test';
import { resetLearningData, uploadDocument } from './support';

test.beforeEach(async ({ page }) => {
  await page.request.get('http://127.0.0.1:4010/reset');
  await resetLearningData(page);
  await page.request.put('/api/settings', { headers: { Origin: 'http://127.0.0.1:3100' }, data: { reading: { filterFormula: false } } });
  await page.request.put('/api/learning/settings', { headers: { Origin: 'http://127.0.0.1:3100' }, data: {
    translation: { showOriginal: true, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' },
  } });
  await page.goto('/');
});

test('settings fit the modal body; only overflowing panes scroll, including in short windows', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 740 });
  await page.getByTestId('sidebar-settings').click();
  await page.getByTestId('settings-tab-reading').click();
  const modal = page.getByRole('dialog');
  const body = modal.locator('.app-modal-body');
  const detail = body.locator('.settings-detail');
  const tags = body.locator('.settings-tags');
  const overflow = (el: HTMLElement) => el.scrollHeight - el.clientHeight;
  await expect(page.getByTestId('settings-reading-filterFormula')).toBeVisible();
  for (const pane of [body, tags, detail]) expect(await pane.evaluate(overflow)).toBe(0);

  await page.getByTestId('settings-tab-model').click();
  await expect.poll(() => detail.evaluate(overflow)).toBeGreaterThan(0);
  expect(await body.evaluate(overflow)).toBe(0);
  await page.setViewportSize({ width: 900, height: 430 });
  await expect.poll(() => tags.evaluate(overflow)).toBeGreaterThan(0);
  const title = modal.locator('.app-modal-header');
  const top = (await title.boundingBox())!.y;
  await detail.evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect(await detail.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await body.evaluate(overflow)).toBe(0);
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
  expect((await title.boundingBox())!.y).toBeCloseTo(top);
  await page.getByTestId('settings-tab-memory').click();
  await expect(page.getByTestId('settings-profile-toggle')).toBeInViewport();
});

test('formula filter persists and turning it on restores a previously translated formula', async ({ page }) => {
  await uploadDocument(page, { name: 'formulas.md', mimeType: 'text/markdown', buffer: Buffer.from(
    '# Formula protection\n\nx²+y²=1\n\nSet $r^2$ as radius.\n\nPrice $100 for this book.\n',
  ) });
  await page.getByTestId('translate-toggle').click();
  const copy = page.getByTestId('office-translation');
  await expect(copy).toContainText('【译】x²+y²=1');
  await expect(copy.locator('.katex')).toHaveCount(1);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByTestId('settings-tab-reading').click();
  await expect(page.locator('.setting-title').filter({ hasText: '翻译过滤公式' })).toBeVisible();
  await expect(page.getByTestId('settings-beta-formula')).toHaveCount(0);
  await page.getByTestId('settings-reading-filterFormula').click();
  await expect.poll(async () => (await (await page.request.get('/api/settings')).json()).settings.reading.filterFormula).toBe(true);
  await page.keyboard.press('Escape');
  await expect(copy).not.toContainText('【译】x²+y²=1');
  await expect(copy).toContainText('x²+y²=1');
  await expect(copy.locator('.katex')).toHaveCount(1);
  await expect(copy).toContainText('【译】Price $100 for this book.');
  await page.reload();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByTestId('settings-tab-reading').click();
  await expect(page.getByTestId('settings-reading-filterFormula')).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: 'test-results/formula-filter-enabled.png', fullPage: true });
});

test('profile and memory chunks fold independently without affecting memory switches', async ({ page }) => {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByTestId('settings-tab-memory').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveCSS('background-color', /^rgba\(.*0\.\d+\)$/);
  await expect(dialog).toHaveCSS('backdrop-filter', /blur\([1-9]/);
  const selected = page.getByTestId('settings-tab-memory');
  await expect(selected).toHaveCSS('outline-width', '1px');
  await expect(selected).toHaveCSS('border-radius', await dialog.evaluate(el => getComputedStyle(el).borderRadius));
  await expect(selected).toHaveCSS('background-color', /^rgba\(.*0\.\d+\)$/);
  const profile = page.getByTestId('settings-profile-toggle');
  const chunks = page.getByTestId('settings-chunks-toggle');
  await expect(profile).toHaveAttribute('aria-expanded', 'true');
  await expect(chunks).toHaveAttribute('aria-expanded', 'true');
  const memoryEnabled = await page.getByTestId('settings-memory-enabled').getAttribute('aria-checked');
  await profile.click();
  await expect(page.locator('#settings-profile-content')).toBeHidden();
  await expect(page.locator('#settings-chunks-content')).toBeVisible();
  await chunks.focus();
  await chunks.press('Enter');
  await expect(page.locator('#settings-chunks-content')).toBeHidden();
  await profile.click();
  await expect(page.locator('#settings-profile-content')).toBeVisible();
  await expect(page.getByTestId('settings-memory-enabled')).toHaveAttribute('aria-checked', memoryEnabled!);
  await page.screenshot({ path: 'test-results/memory-collapse.png', fullPage: true });
});
