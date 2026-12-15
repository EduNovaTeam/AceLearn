import { expect, test, type Locator, type Page } from '@playwright/test';
import { closeSettings, openSettings, resetLearningData, uploadDocument } from './support';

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
  await search.click();
  await expect(page.getByTestId('session-search-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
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
  expect(await hint(settings, handle, '拖动调整顺序')).toEqual(expected);
  await closeSettings(settings);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
});
