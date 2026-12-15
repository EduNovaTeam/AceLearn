import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { closeSettings, E2E_BASE_URL, openSettings, pageOffsetFromCentre, resetLearningData, sessionRow, uploadDocument } from './support';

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

test('shortcuts open settings and search without the old guide; session cycling respects the displayed order and dialogs', async ({ page }) => {
  await expect(page.getByTestId('sidebar-shortcuts')).toHaveCount(0);
  await press(page, '/');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const opened = page.waitForEvent('popup');
  await press(page, ',');
  const settings = await opened;
  await expect(settings).toHaveURL('/settings');
  await expect(settings.getByTestId('settings-tab-general')).toBeVisible();
  await settings.getByRole('button', { name: '快捷键', exact: true }).click();
  await expect(settings.getByTestId('shortcut-key-previousPage')).toHaveText('PageUp');
  await expect(settings.getByTestId('shortcut-key-capture')).toBeVisible();
  await expect(settings.getByTestId('shortcut-key-stop')).toBeVisible();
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

test('custom shortcuts reject conflicts, cancel, persist, unbind, restore and update live hints', async ({ page }) => {
  const prefix = process.platform === 'darwin' ? '⌘' : 'Ctrl';
  const readerSearch = page.getByTestId('sidebar-search');
  const saved = (await (await page.request.get('/api/settings')).json()).settings.shortcuts;
  try {
    let settings = await openSettings(page, 'shortcuts');
    const key = (action: string) => settings.getByTestId(`shortcut-key-${action}`);
    const search = key('search');
    await settings.setViewportSize({ width: 820, height: 640 });
    await expect(search).toHaveText(`${prefix} + K`);
    await settings.screenshot({ path: 'test-results/shortcut-settings.png', animations: 'disabled' });
    const filter = settings.getByRole('textbox', { name: '搜索操作或快捷键' });
    await filter.fill('搜索会话');
    await expect(key('open')).toHaveCount(0);
    await search.click();
    await press(settings, 'n');
    await expect(settings.getByRole('alert')).toContainText('新建会话');
    await settings.keyboard.press('Escape');
    await expect(search).toHaveText(`${prefix} + K`);
    await search.click();
    await press(settings, 'v');
    await expect(settings.getByRole('alert')).toContainText('该按键不可用');
    await press(settings, 'j');
    await expect(search).toHaveText(`${prefix} + J`);
    await readerSearch.hover();
    await expect(page.getByRole('tooltip').locator('kbd')).toHaveText(`${prefix} + J`);
    await press(page, 'k');
    await expect(page.getByTestId('session-search-input')).toHaveCount(0);
    await press(page, 'j');
    await expect(page.getByTestId('session-search-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await closeSettings(settings);
    await page.reload();
    settings = await openSettings(page, 'shortcuts');
    await expect(key('search')).toHaveText(`${prefix} + J`);
    await key('search').click();
    await settings.keyboard.press('Backspace');
    await expect(key('search')).toHaveText('未设置');
    await readerSearch.hover();
    await expect(page.getByRole('tooltip')).toHaveText('搜索会话');
    await press(page, 'j');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await settings.getByTestId('shortcut-restore-search').click();
    await expect(key('search')).toHaveText(`${prefix} + K`);
    await key('open').click();
    await press(settings, 'Shift+p');
    await expect(key('open')).toHaveText(`${prefix} + Shift + P`);
    await key('newSession').click();
    await settings.keyboard.press('F8');
    await expect(key('newSession')).toHaveText('F8');
    await page.getByTestId('sidebar-new-chat').hover();
    await expect(page.getByRole('tooltip').locator('kbd')).toHaveText('F8');
    const picker = page.waitForEvent('filechooser');
    await press(page, 'Shift+p');
    await (await picker).setFiles({ name: 'keyboard.md', mimeType: 'text/markdown', buffer: Buffer.from('# Keyboard') });
    await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
    await page.keyboard.press('F8');
    await expect(page.getByTestId('upload-dragger')).toBeVisible();
    const reset = settings.getByTestId('shortcut-reset-all');
    await reset.click();
    await expect(key('newSession')).toHaveText('F8');
    await reset.click();
    await expect(key('open')).toHaveText(`${prefix} + O`);
    await expect(key('newSession')).toHaveText(`${prefix} + N`);
    await expect(reset).toBeDisabled();
    await settings.setViewportSize({ width: 640, height: 360 });
    expect(await settings.locator('.settings-detail').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally {
    await page.request.put('/api/settings', { headers: { Origin: E2E_BASE_URL }, data: { shortcuts: saved } });
  }
});

test('custom send and newline shortcuts work in both the composer and question editor', async ({ page }) => {
  await pdf(page);
  const saved = (await (await page.request.get('/api/settings')).json()).settings.shortcuts;
  try {
    const settings = await openSettings(page, 'shortcuts');
    const send = settings.getByTestId('shortcut-key-send');
    await send.click();
    await press(settings, 'Enter');
    await expect(send).toHaveText(/\+ Enter/);
    const newline = settings.getByTestId('shortcut-key-newline');
    await newline.click();
    await settings.keyboard.press('Alt+Enter');
    await expect(newline).toHaveText('Alt + Enter');
    await closeSettings(settings);
    const input = page.getByRole('textbox', { name: '你的问题' });
    await input.fill('第一行');
    await page.getByTestId('composer-send').hover();
    await expect(page.getByRole('tooltip').locator('kbd')).toHaveText(/\+ Enter/);
    await input.press('Enter');
    await expect(input).toHaveValue('第一行');
    await input.press('Alt+Enter');
    await expect(input).toHaveValue('第一行\n');
    await input.press('ControlOrMeta+Enter');
    await expect(page.locator('[data-testid="message"].assistant')).toHaveAttribute('data-status', 'completed');
    await page.getByTestId('message-edit').click();
    const editor = page.getByTestId('message-editor').locator('textarea');
    await editor.fill('改写');
    await editor.press('Enter');
    await expect(editor).toHaveValue('改写');
    await editor.press('Alt+Enter');
    await expect(editor).toHaveValue('改写\n');
    await editor.press('ControlOrMeta+Enter');
    await expect(editor).toHaveCount(0);
    await expect(page.locator('[data-testid="message"].user .user-text')).toHaveText('改写');
  } finally {
    await page.request.put('/api/settings', { headers: { Origin: E2E_BASE_URL }, data: { shortcuts: saved } });
  }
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
