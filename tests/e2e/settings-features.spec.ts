import { expect, test } from '@playwright/test';
import { closeSettings, openSettings, resetLearningData, uploadDocument } from './support';

test.beforeEach(async ({ page }) => {
  await page.request.get('http://127.0.0.1:4010/reset');
  await resetLearningData(page);
  await page.request.put('/api/settings', { headers: { Origin: 'http://127.0.0.1:3100' }, data: { reading: { filterFormula: false } } });
  await page.request.put('/api/learning/settings', { headers: { Origin: 'http://127.0.0.1:3100' }, data: {
    translation: { showOriginal: true, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' },
  } });
  await page.goto('/');
});

test('settings use one independent window; only overflowing panes scroll, even in short windows', async ({ page: reader }) => {
  const page = await openSettings(reader, 'reading');
  await expect(page).toHaveTitle('设置 · AceLearn');
  await expect(reader.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('sidebar-slot')).toHaveCount(0);
  await reader.getByTestId('sidebar-settings').click();
  await expect(page.getByTestId('settings-tab-reading')).toHaveAttribute('aria-current', 'page');
  expect(reader.context().pages()).toHaveLength(2);
  await page.setViewportSize({ width: 820, height: 640 });
  const body = page.getByRole('main');
  const detail = body.locator('.settings-detail');
  const tags = body.locator('.settings-tags');
  const overflow = (el: HTMLElement) => el.scrollHeight - el.clientHeight;
  await expect(page.getByTestId('settings-reading-filterFormula')).toBeVisible();
  for (const pane of [body, tags, detail]) expect(await pane.evaluate(overflow)).toBe(0);

  await page.getByTestId('settings-tab-model').click();
  await expect.poll(() => detail.evaluate(overflow)).toBeGreaterThan(0);
  expect(await body.evaluate(overflow)).toBe(0);
  await page.setViewportSize({ width: 640, height: 280 });
  await expect.poll(() => tags.evaluate(overflow)).toBeGreaterThan(0);
  const top = (await tags.boundingBox())!.y;
  await detail.evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect(await detail.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await body.evaluate(overflow)).toBe(0);
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
  expect((await tags.boundingBox())!.y).toBeCloseTo(top);
  await page.getByTestId('settings-tab-memory').click();
  await expect(page.getByTestId('settings-profile-toggle')).toBeInViewport();
  await page.getByTestId('settings-tab-general').click();
  await page.locator('.language-select').click();
  const menu = page.locator('.n-base-select-menu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(page.getByTestId('settings-tab-general')).toBeVisible();
  await closeSettings(page);
  await expect(reader.getByTestId('upload-dragger')).toBeVisible();
});

test('closing settings with an active field saves it without reopening the reader or losing its draft', async ({ page }) => {
  await uploadDocument(page, { name: '编辑设置.md', mimeType: 'text/markdown', buffer: Buffer.from('# Section\n\nText') });
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('保留这段草稿');
  const url = page.url();
  const settings = await openSettings(page, 'chat');
  const limit = settings.getByTestId('settings-chat-maxQuotes').locator('input');
  const previous = Number(await limit.inputValue());
  const next = previous === 9 ? 10 : 9;
  try {
    await limit.fill(String(next));
    await closeSettings(settings);
    await expect(page).toHaveURL(url);
    await expect(input).toHaveValue('保留这段草稿');
    const reopened = await openSettings(page, 'chat');
    await expect(reopened.getByTestId('settings-chat-maxQuotes').locator('input')).toHaveValue(String(next));
  } finally {
    await page.request.put('/api/settings', { headers: { Origin: new URL(url).origin }, data: { chat: { maxQuotes: previous } } });
  }
});

test('formula filter persists and turning it on restores a previously translated formula', async ({ page }) => {
  await uploadDocument(page, { name: 'formulas.md', mimeType: 'text/markdown', buffer: Buffer.from(
    '# Formula protection\n\nx²+y²=1\n\nSet $r^2$ as radius.\n\nPrice $100 for this book.\n',
  ) });
  await page.getByTestId('translate-toggle').click();
  const copy = page.getByTestId('office-translation');
  await expect(copy).toContainText('【译】x²+y²=1');
  await expect(copy.locator('.katex')).toHaveCount(1);
  const settings = await openSettings(page, 'reading');
  await expect(settings.locator('.setting-title').filter({ hasText: '翻译过滤公式' })).toBeVisible();
  await expect(settings.getByTestId('settings-beta-formula')).toHaveCount(0);
  await settings.getByTestId('settings-reading-filterFormula').click();
  await expect.poll(async () => (await (await page.request.get('/api/settings')).json()).settings.reading.filterFormula).toBe(true);
  await expect(copy).not.toContainText('【译】x²+y²=1');
  await expect(copy).toContainText('x²+y²=1');
  await expect(copy.locator('.katex')).toHaveCount(1);
  await expect(copy).toContainText('【译】Price $100 for this book.');
  await closeSettings(settings);
  await page.reload();
  const reopened = await openSettings(page, 'reading');
  await expect(reopened.getByTestId('settings-reading-filterFormula')).toHaveAttribute('aria-checked', 'true');
  await reopened.screenshot({ path: 'test-results/formula-filter-enabled.png', fullPage: true });
});

test('profile and memory chunks fold independently without affecting memory switches', async ({ page: reader }) => {
  const page = await openSettings(reader, 'memory');
  const surface = page.getByRole('main');
  await expect(surface).toHaveCSS('background-color', /^rgba\(.*0\.\d+\)$/);
  await expect(surface).toHaveCSS('backdrop-filter', /blur\([1-9]/);
  const selected = page.getByTestId('settings-tab-memory');
  await expect(selected).toHaveCSS('outline-width', '1px');
  await expect(selected).toHaveCSS('border-radius', await surface.evaluate(el => getComputedStyle(el).getPropertyValue('--nw-radius').trim()));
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
