import { expect, test, type Locator, type Page } from '@playwright/test';
import { closeSearch, closeSettings, E2E_BASE_URL, openSearch, openSettings, resetLearningData, uploadDocument } from './support';

async function surface(element: Locator) {
  return element.evaluate(el => {
    const style = getComputedStyle(el);
    const { backgroundColor, color, border, borderRadius, boxShadow, padding, fontSize, lineHeight } = style;
    return { backgroundColor, color, border, borderRadius, boxShadow, padding, fontSize, lineHeight };
  });
}

async function hint(page: Page, trigger: Locator, text: string | RegExp, shortcut?: string) {
  await trigger.hover();
  const tip = page.getByRole('tooltip');
  await expect(tip.locator('.tooltip-line > span')).toHaveText(text);
  if (shortcut) await expect(tip.locator('kbd')).toHaveText(shortcut);
  else await expect(tip.locator('kbd')).toHaveCount(0);
  await expect(tip).toBeInViewport({ ratio: 1 });
  expect(await trigger.getAttribute('title')).toBeNull();
  return surface(tip);
}

test('turning off hover hints hides tooltips but keeps translation options on hover in the reader', async ({ page }) => {
  await resetLearningData(page);
  const headers = { Origin: E2E_BASE_URL };
  const { settings: { translation } } = await (await page.request.get('/api/learning/state')).json();
  await page.request.put('/api/learning/settings', { headers, data: {
    translation: { showOriginal: true, sourceLanguage: 'auto', targetLanguage: 'de' },
  } });
  await page.goto('/');
  await uploadDocument(page, { name: 'Hints.md', mimeType: 'text/markdown', buffer: Buffer.from(
    '# Reading\n\nA complete sentence with enough words to translate in the preview.',
  ) });
  const toggle = page.getByTestId('translate-toggle');
  await expect(toggle).toBeEnabled();
  const settings = await openSettings(page, 'general');
  const hints = settings.getByRole('switch', { name: '悬浮提示' });
  await expect(hints).toHaveAttribute('aria-checked', 'true');
  const arrow = page.getByTestId('translate-menu');
  try {
    await hints.click();
    await expect(hints).toHaveAttribute('aria-checked', 'false');
    await expect(arrow).toHaveCount(0);
    await settings.getByTestId('settings-tab-search').click();
    await settings.getByTestId('settings-search-drag-bocha').hover();
    await page.getByTestId('sidebar-search').hover();
    // Observe both windows beyond the normal 400/450ms hover delays, not just immediately after pointer entry.
    await page.waitForTimeout(650);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await expect(settings.getByRole('tooltip')).toHaveCount(0);
    await toggle.hover();
    const options = page.getByTestId('translate-options');
    await expect(options).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(options.getByTestId('translate-source')).toBeVisible();
    const target = options.getByTestId('translate-target');
    await target.click();
    const systemLanguage = options.locator('.n-base-select-option').filter({ hasText: '系统语言（简体中文）' });
    const savedTarget = page.waitForResponse(r => r.url().endsWith('/api/learning/settings') && r.request().method() === 'PUT');
    await systemLanguage.click();
    expect((await savedTarget).ok()).toBe(true);
    await expect(target).toContainText('系统语言（简体中文）');
    await options.getByTestId('translate-source').hover();
    await expect(options).toBeVisible();
    await page.mouse.move(10, 10);
    await expect(options).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await closeSettings(settings);
    await page.reload();
    await expect(toggle).toBeEnabled();
    await expect(arrow).toHaveCount(0);
    await toggle.hover();
    await expect(options).toBeVisible();
    await expect(target).toContainText('系统语言（简体中文）');
    await page.mouse.move(10, 10);
    await expect(options).toBeHidden();
    const reopened = await openSettings(page, 'general');
    const reloaded = reopened.getByTestId('settings-hover-hints');
    await expect(reloaded).toHaveAttribute('aria-checked', 'false');
    await reloaded.click();
    await expect(arrow).toHaveCount(0);
    await page.getByTestId('sidebar-search').hover();
    await expect(page.getByRole('tooltip')).toContainText('搜索会话');
    await toggle.hover();
    await expect(options).toBeVisible();
    await reopened.getByTestId('settings-tab-search').click();
    await reopened.getByTestId('settings-search-drag-bocha').hover();
    await expect(reopened.getByRole('tooltip')).toContainText('拖动调整顺序');
  } finally {
    await page.request.put('/api/settings', { headers, data: { hoverHints: true } });
    await page.request.put('/api/learning/settings', { headers, data: { translation: translation ?? { showOriginal: true, sourceLanguage: 'auto', targetLanguage: 'browser' } } });
  }
});

test('reader, settings and interactive translation options share the theme surface without clipping', async ({ page }) => {
  await resetLearningData(page);
  await page.goto('/');
  const name = '嵌入式系统与实时任务调度 · 第一章讲义.md';
  const target = '长链接'.repeat(140);
  await uploadDocument(page, { name, mimeType: 'text/markdown', buffer: Buffer.from(
    `# 第一节\n\nA paragraph describing scheduling and execution on a processor.\n\n[[${target}|参考链接]]`,
  ) });
  const search = page.getByTestId('sidebar-search');
  const mod = process.platform === 'darwin' ? '⌘' : 'Ctrl';
  const expected = await hint(page, search, '搜索会话', `${mod} + K`);
  expect(expected.border).toContain('solid');
  expect(expected.boxShadow).not.toBe('none');
  await expect(page.getByRole('tooltip')).toHaveCSS('pointer-events', 'none');
  await hint(page, page.getByTestId('sidebar-new-chat'), '新建会话', `${mod} + N`);
  const searchWindow = await openSearch(page);
  await closeSearch(searchWindow);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await hint(page, page.getByTestId('session-row').getByRole('tab'), name)).toEqual(expected);
  expect(await hint(page, page.getByTestId('chat-tab-new'), '新对话', `${mod} + T`)).toEqual(expected);
  expect(await hint(page, page.getByTestId('document-zoom'), /适配/, `${mod} + 0`)).toEqual(expected);
  await page.screenshot({ path: 'test-results/reader-tooltip.png' });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  const link = page.getByTestId('document-preview').locator('.md-wikilink').first();
  expect(await hint(page, link, target)).toEqual(expected);
  const tip = page.getByRole('tooltip');
  expect(await tip.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
  await tip.hover();
  await page.mouse.wheel(0, 200);
  await expect.poll(() => tip.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await page.getByTestId('translate-toggle').hover();
  const options = page.locator('.n-popover').filter({ has: page.getByTestId('translate-options') });
  await expect(options).toBeVisible();
  await expect(tip).toHaveCount(0);
  expect(await surface(options)).toEqual(expected);
  await page.mouse.move(10, 10);
  await expect(options).toBeHidden();

  const settings = await openSettings(page, 'search');
  const handle = settings.getByTestId('settings-search-drag-bocha');
  expect(await hint(settings, handle, '点击展开或收起，拖动调整顺序')).toEqual(expected);
  await closeSettings(settings);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
});
