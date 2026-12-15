import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { closeSettings, E2E_BASE_URL, pageOffsetFromCentre, resetLearningData, sessionRow, uploadDocument } from './support';

const provider = 'http://127.0.0.1:4010';
const mod = 'ControlOrMeta';
const pdf = async (page: Page, name = 'Keys') => uploadDocument(page, {
  name: `${name}.pdf`, mimeType: 'application/pdf', buffer: await lesson(false, name),
});
const press = (page: Page, key: string) => page.keyboard.press(`${mod}+${key}`);

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
  await page.request.get(`${provider}/reset`);
  await page.goto('/');
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
});

test('shortcuts open help, settings and search; session cycling respects the displayed order and dialogs', async ({ page }) => {
  await press(page, '/');
  const guide = page.getByRole('dialog', { name: '键盘快捷键' });
  await expect(guide).toBeVisible();
  await expect(guide).toContainText('上一页或上一节');
  await expect(guide).toContainText('区域截图');
  await expect(guide).toContainText('停止回答');
  await press(page, 'k');
  await expect(page.getByTestId('session-search-input')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/shortcuts.png' });
  await page.keyboard.press('Escape');
  await expect(guide).toBeHidden();
  const opened = page.waitForEvent('popup');
  await press(page, ',');
  const settings = await opened;
  await expect(settings).toHaveURL('/settings');
  await expect(settings.getByTestId('settings-tab-general')).toBeVisible();
  await closeSettings(settings);
  for (const name of ['Alpha', 'Beta', 'Gamma']) {
    await press(page, 'n');
    await pdf(page, name);
  }
  const titles = await page.getByTestId('session-row').getByRole('tab').allTextContents();
  const current = titles.indexOf('Gamma.pdf');
  expect(current).toBeGreaterThanOrEqual(0);
  for (const step of [1, 2, 3, -1]) {
    await page.keyboard.press(step < 0 ? 'Control+Shift+Tab' : 'Control+Tab');
    await expect(sessionRow(page, titles[(current + step + 3) % 3])).toHaveClass(/active/);
    await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  }
  await press(page, 'k');
  await expect(page.getByTestId('session-search-input')).toBeFocused();
  const url = page.url();
  await press(page, 'n');
  await page.keyboard.press('Control+Tab');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page).toHaveURL(url);
  await press(page, 'n');
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
  await page.keyboard.press('Control+Shift+Tab');
  await expect(sessionRow(page, titles.at(-1)!)).toHaveClass(/active/);
});

test('shortcuts navigate, zoom and fit just the preview; respect text editing, composition and collapsed panels', async ({ page }) => {
  await pdf(page);
  const focus = page.getByTestId('page-focus');
  await press(page, 'g');
  const jump = page.getByTestId('page-indicator-input').locator('input');
  await expect(jump).toBeFocused();
  await jump.fill('2');
  await page.keyboard.press('End');
  await expect(focus).toHaveAttribute('data-page', '1');
  await jump.press('Enter');
  await expect(focus).toHaveAttribute('data-page', '2');
  for (const [key, pageNumber] of [['PageDown', '3'], ['PageDown', '3'], ['Home', '1'], ['End', '3'], ['PageUp', '2']]) {
    await page.keyboard.press(key);
    await expect(focus).toHaveAttribute('data-page', pageNumber);
  }
  await expect.poll(async () => Math.abs(await pageOffsetFromCentre(page, 2))).toBeLessThan(2);
  const width = await page.getByTestId('chat-slot').evaluate(el => el.clientWidth);
  await press(page, '=');
  await expect(page.getByTestId('document-zoom')).toHaveText('110%');
  await press(page, 'Shift+Equal');
  await expect(page.getByTestId('document-zoom')).toHaveText('120%');
  await press(page, '-');
  await expect(page.getByTestId('document-zoom')).toHaveText('110%');
  expect(await page.getByTestId('chat-slot').evaluate(el => el.clientWidth)).toBe(width);
  await press(page, '0');
  await expect(page.getByTestId('document-zoom')).toHaveText('100%');
  await press(page, '[');
  await expect(page.getByTestId('explanation-expand')).toBeVisible();
  await press(page, 'Shift+g');
  const menu = page.getByTestId('explanation-page-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem').nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  await expect(focus).toHaveAttribute('data-page', '1');
  await press(page, ']');
  await expect(page.getByTestId('chat-expand')).toBeVisible();
  await page.keyboard.press('/');
  const input = page.getByRole('textbox', { name: '你的问题' });
  await expect(input).toBeFocused();
  await input.press('/');
  await expect(input).toHaveValue('/');
  for (const key of ['PageDown', 'End', 'Home', 'ControlOrMeta+End']) await input.press(key);
  const modifier = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true };
  await input.dispatchEvent('keydown', { key: 'e', ...modifier, isComposing: true });
  await input.dispatchEvent('keydown', { key: 'e', ...modifier, repeat: true });
  await expect(page.getByTestId('explanation-empty')).toBeVisible();
  await expect(focus).toHaveAttribute('data-page', '1');
  expect((await (await page.request.get(`${provider}/state`)).json()).requests).toHaveLength(0);
});

test('shortcuts follow Markdown heading depth, pick a heading and quote the live selection without a pointerup', async ({ page }) => {
  const headers = { Origin: E2E_BASE_URL };
  const { settings } = await (await page.request.get('/api/settings')).json();
  try {
    await page.request.put('/api/settings', { headers, data: { reading: { markdownHeadingDepth: 1 } } });
    await page.reload();
    const source = '# One\n\nSelected paragraph\n\n## Nested\n\nMore text\n\n# Two\n\nSecond\n\n# Three\n\nLast';
    await uploadDocument(page, { name: 'Chapters.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
    const title = page.getByTestId('explanation-title');
    await page.keyboard.press('Home');
    await expect(title).toHaveText('「One」讲解');
    await page.keyboard.press('PageDown');
    await expect(title).toHaveText('「Two」讲解');
    await page.keyboard.press('PageUp');
    await expect(title).toHaveText('「One」讲解');
    await page.keyboard.press('End');
    await expect(title).toHaveText('「Three」讲解');
    await press(page, 'g');
    const menu = page.getByTestId('explanation-page-menu');
    await expect(menu.getByRole('menuitem')).toHaveText(['One', 'Two', 'Three']);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(title).toHaveText('「Two」讲解');
    await page.locator('section.md-unit p').first().selectText();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+u' : 'Control+Shift+q');
    await expect(page.getByTestId('pending-quotes').getByTestId('quote-chip')).toHaveText('Selected paragraph');
  } finally {
    await page.request.put('/api/settings', { headers, data: { reading: settings.reading } });
  }
});

test('shortcuts start explanation and translation, switch conversations, stop only the active reply and jump to the bottom', async ({ page }) => {
  await pdf(page);
  await press(page, 'e');
  const explanation = page.getByTestId('explanation-message');
  await expect(explanation).toHaveAttribute('data-status', 'completed', { timeout: 15000 });
  await press(page, '[');
  await press(page, 'e');
  await expect(explanation).toBeVisible();
  await expect(page.getByTestId('page-explanation')).toHaveAttribute('aria-busy', 'false');
  expect((await (await page.request.get(`${provider}/state`)).json()).requests).toHaveLength(1);
  await press(page, 'Shift+t');
  await expect(page.getByTestId('pdf-translation-layer').first()).toContainText('【译】');
  await press(page, 'Shift+t');
  await expect(page.getByTestId('translate-toggle')).toHaveAttribute('aria-pressed', 'false');
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('慢速回答');
  await input.press('Enter');
  const answer = page.locator('[data-testid="message"].assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'streaming');
  await press(page, 't');
  const tabs = page.getByTestId('chat-tab');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.last()).toHaveClass(/active/);
  await press(page, '.');
  await expect(tabs.first().getByTestId('chat-tab-busy')).toBeVisible();
  await press(page, 'Shift+BracketLeft');
  await expect(tabs.first()).toHaveClass(/active/);
  await press(page, '.');
  await expect(answer).toHaveAttribute('data-status', 'stopped');
  await press(page, 'Shift+BracketRight');
  await expect(tabs.last()).toHaveClass(/active/);
  await input.fill('滚动回答');
  await input.press('Enter');
  await expect(answer).toHaveAttribute('data-status', 'completed', { timeout: 20000 });
  const remaining = () => page.getByTestId('chat-viewport').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect.poll(remaining).toBeGreaterThan(240);
  await expect(input).toBeFocused();
  await press(page, 'End');
  await expect.poll(remaining).toBeLessThan(3);
});
