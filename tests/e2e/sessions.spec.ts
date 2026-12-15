import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { closeSearch, closeSettings, E2E_BASE_URL, openSearch, openSettings, resetLearningData, sessionRow, uploadDocument } from './support';

async function provider(page: Page): Promise<{ requests: unknown[]; aborted: number }> {
  const response = await page.request.get('http://127.0.0.1:4010/state');
  return response.json();
}

async function newSession(page: Page): Promise<void> {
  await page.getByRole('button', { name: '新建会话', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
}

async function ask(page: Page, text: string): Promise<void> {
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill(text);
  await input.press('Enter');
  await expect(page.locator('[data-testid="message"].assistant').last())
    .toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
}

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
  await page.request.get('http://127.0.0.1:4010/reset');
  await page.goto('/');
});

test('closes a used courseware tab only after a second click and never offers rename', async ({ page }) => {
  await uploadDocument(page, { name: 'Alpha.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Close') });
  const url = page.url();
  await ask(page, '这份课件的重点');
  const row = sessionRow(page, 'Alpha.pdf');
  await expect(page.getByRole('button', { name: '修改名称' })).toHaveCount(0);
  const beforeClose = await row.boundingBox();
  await row.hover();
  await row.getByTestId('session-close').click();
  await expect(row).toBeVisible();
  expect(await row.boundingBox()).toEqual(beforeClose);
  await expect(page).toHaveURL(url);
  await page.mouse.move(600, 200);
  await row.hover();
  await row.getByTestId('session-close').click();
  await expect(row).toBeVisible();
  await row.getByTestId('session-close').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
  await expect(page.getByTestId('session-row')).toHaveCount(0);
  expect((await (await page.request.get('/api/learning/sessions')).json()).sessions).toEqual([]);
});

test('sessions keep their own messages; deleting another session leaves the open one and the route alone', async ({ page }) => {
  await uploadDocument(page, { name: 'Alpha.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'AlphaOnly') });
  await ask(page, 'Alpha 的问题');
  const alphaUrl = page.url();

  await newSession(page);
  await uploadDocument(page, { name: 'Beta.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'BetaOnly') });
  await expect(sessionRow(page, 'Beta.pdf')).toHaveClass(/active/);
  await expect(page.getByTestId('message')).toHaveCount(0);
  await expect(page.getByText('有什么想问的？')).toBeVisible();

  await sessionRow(page, 'Alpha.pdf').click();
  await expect(page).toHaveURL(alphaUrl);
  await expect(sessionRow(page, 'Alpha.pdf')).toHaveClass(/active/);
  await expect(page.getByTestId('message')).toHaveCount(2);
  await expect(page.locator('[data-testid="message"].user').first()).toContainText('Alpha 的问题');

  // An unused background tab closes immediately without affecting the current document.
  await sessionRow(page, 'Beta.pdf').hover();
  await sessionRow(page, 'Beta.pdf').getByTestId('session-close').click();
  await expect(sessionRow(page, 'Beta.pdf')).toHaveCount(0);
  await expect(sessionRow(page, 'Alpha.pdf')).toBeVisible();
  await expect(page).toHaveURL(alphaUrl);
  await expect(page.getByTestId('message')).toHaveCount(2);

  await page.reload();
  await expect(page).toHaveURL(alphaUrl);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('[data-testid="message"].user').first()).toContainText('Alpha 的问题');
  expect((await provider(page)).requests).toHaveLength(1);
});

test('switching sessions finishes and saves the current answer without aborting it', async ({ page }) => {
  await uploadDocument(page, { name: 'Alpha.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'AlphaOnly') });
  const alphaUrl = page.url();
  await newSession(page);
  await uploadDocument(page, { name: 'Beta.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'BetaOnly') });
  const betaUrl = page.url();
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('慢速回答');
  await input.press('Enter');
  await expect.poll(async () => (((await page.locator('[data-testid="message"].assistant').first()
    .getByTestId('message-content').textContent()) ?? '').length)).toBeGreaterThan(0);
  await expect.poll(async () => (await provider(page)).requests.length).toBe(1);

  await sessionRow(page, 'Alpha.pdf').click();
  await expect(page).toHaveURL(alphaUrl);
  await expect(page.getByTestId('session-settling')).toBeVisible();
  await expect(sessionRow(page, 'Alpha.pdf')).toHaveClass(/active/, { timeout: 20_000 });
  expect((await provider(page)).aborted).toBe(0);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(sessionRow(page, 'Alpha.pdf')).toHaveClass(/active/);
  await expect(page.getByTestId('message')).toHaveCount(0);
  // 会话转换期间侧栏整体置灰；等 Alpha 打开完成再切回 Beta。
  await expect(sessionRow(page, 'Beta.pdf')).not.toHaveClass(/disabled/);

  await sessionRow(page, 'Beta.pdf').click();
  await expect(page).toHaveURL(betaUrl);
  const answer = page.locator('[data-testid="message"].assistant').first();
  await expect(answer).toHaveAttribute('data-status', 'completed');
  await expect(answer).toContainText('部分回答 30。');
  await expect(page.getByText('已停止', { exact: true })).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('[data-testid="message"].assistant').first()).toHaveAttribute('data-status', 'completed');
  await expect(page.locator('[data-testid="message"].assistant').first()).toContainText('部分回答 30。');
});

test('an unknown session id reports the missing session and returns to the upload page', async ({ page }) => {
  await page.goto('/read/00000000-0000-4000-8000-000000000000');
  // 路由回到默认页时用提示消息告知（工作区顶部的警示条也会显示同一句）。
  await expect(page.locator('.n-message__content', { hasText: '会话不存在或已被删除。' })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
  await expect(page.getByTestId('session-row')).toHaveCount(0);
});

test('the sidebar search finds sessions by name, courseware or message text and opens the pick', async ({ page }) => {
  await uploadDocument(page, { name: 'Alpha.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'SearchA') });
  await ask(page, '傅里叶变换的能量');
  const alphaUrl = page.url();
  await newSession(page);
  await uploadDocument(page, { name: 'Beta.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'SearchB') });

  const search = await openSearch(page);
  const input = search.getByTestId('session-search-input');
  await expect(search).toHaveTitle('搜索会话 · AceLearn');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const dialog = search.getByRole('main');
  await expect(dialog).toHaveCSS('background-color', /^rgba\(.*0\.\d+\)$/);
  await expect(dialog).toHaveCSS('backdrop-filter', /blur\([1-9]/);
  const results = search.getByTestId('session-search-result');
  // 空查询列出最近会话（最新在前）。
  await expect(results).toHaveCount(2);
  await expect(results.first()).toContainText('Beta.pdf');
  await expect(results.nth(1)).toContainText('2 条消息');
  await input.press('ArrowDown');
  await expect(results.first()).toBeFocused();
  await expect(results.first()).toHaveCSS('outline-width', '2px');
  await results.first().press('ArrowUp');
  await expect(input).toBeFocused();

  // 按对话内容命中，显示带高亮的片段。
  await input.fill('能量');
  await expect(results).toHaveCount(1);
  await expect(results.first().locator('.search-row-snippet mark.search-hit')).toHaveText('能量');
  await input.fill('不存在的内容');
  await expect(search.getByText('未找到匹配的会话')).toBeVisible();

  // 按名称命中，回车 / 点击打开对应会话。
  await input.fill('alpha');
  await expect(results).toHaveCount(1);
  await expect(results.first().locator('.search-row-title mark.search-hit')).toHaveText('Alpha');
  const closed = search.waitForEvent('close');
  await results.first().click();
  await closed;
  await expect(page).toHaveURL(alphaUrl);
  await expect(sessionRow(page, 'Alpha.pdf')).toHaveClass(/active/);
  expect(search.isClosed()).toBe(true);
});

test('independent search preserves the query, follows new sessions and changes size with both windows', async ({ page }) => {
  const original = (await (await page.request.get('/api/settings')).json()).settings.uiFontSize;
  const extraStateRequests: string[] = [];
  page.context().on('request', req => {
    if (req.url().endsWith('/api/learning/state') && req.frame().url().endsWith('/search')) extraStateRequests.push(req.url());
  });
  const file = (name: string) => ({ name, mimeType: 'text/markdown', buffer: Buffer.from('# One\n\nA paragraph.') });
  try {
    await uploadDocument(page, file('Alpha.md'));
    const alpha = page.url();
    const draft = page.getByRole('textbox', { name: '你的问题' });
    await draft.fill('保留搜索前的草稿');
    const search = await openSearch(page);
    const input = search.getByTestId('session-search-input');
    const results = search.getByTestId('session-search-result');
    await input.fill('Alpha');
    await expect(results).toHaveCount(1);
    await input.press('ArrowDown');
    await expect(results.first()).toBeFocused();
    await page.getByTestId('sidebar-search').click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Alpha');
    expect(page.context().pages()).toHaveLength(2);
    await expect(draft).toHaveValue('保留搜索前的草稿');
    const settings = await openSettings(page, 'personalization');
    expect(page.context().pages()).toHaveLength(3);
    const field = settings.getByTestId('settings-font-number').locator('input');
    await field.fill('15.25');
    await field.press('Enter');
    await expect(results.first().locator('.search-row-title')).toHaveCSS('font-size', '15.25px');
    await expect(page.getByTestId('sidebar-search')).toHaveCSS('font-size', '15.25px');
    await expect(input).toHaveValue('Alpha');
    await closeSettings(settings);
    await search.setViewportSize({ width: 640, height: 410 });
    await search.screenshot({ path: 'test-results/session-search.png', animations: 'disabled' });
    await search.getByRole('button', { name: '清空搜索' }).click();
    await expect(input).toHaveValue('');
    await newSession(page);
    await uploadDocument(page, file('Beta.md'));
    await expect(results).toHaveCount(2);
    await input.fill('Alpha');
    await expect(results).toHaveCount(1);
    await input.press('ArrowDown');
    await expect(results.first()).toBeFocused();
    const selected = search.waitForEvent('close');
    await search.keyboard.down('Enter');
    await selected;
    await expect(page).toHaveURL(alpha);
    await expect(sessionRow(page, 'Alpha.md')).toHaveClass(/active/);
    const again = await openSearch(page);
    await expect(again.getByTestId('session-search-input')).toHaveValue('');
    await closeSearch(again);
    await expect(page).toHaveURL(alpha);
    expect(extraStateRequests).toEqual([]);
  } finally {
    await page.request.put('/api/settings', { headers: { Origin: E2E_BASE_URL }, data: { uiFontSize: original } });
  }
});

test('「启动时恢复上次的会话」 reopens the session the app was left on; the new-session page and the switch off start on /', async ({ page }) => {
  const restore = (restoreLastSession: boolean) => page.request.put('/api/settings', {
    data: { reading: { restoreLastSession } }, headers: { Origin: E2E_BASE_URL },
  });
  const stored = async () => (await (await page.request.get('/api/learning/state')).json()).settings.lastSessionId;
  try {
    await uploadDocument(page, { name: 'Restore.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Restore') });
    const url = page.url();
    const sessionId = url.split('/').at(-1);
    // Off (the default): a new start opens the new-session page.
    await page.goto('/');
    await expect(page.getByTestId('upload-dragger')).toBeVisible();
    await sessionRow(page, 'Restore.pdf').click();
    await expect(page).toHaveURL(url);
    await expect.poll(stored).toBe(sessionId);

    expect((await restore(true)).status()).toBe(200);
    await page.goto('/');
    await expect(page).toHaveURL(url);
    await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');

    // Left on the new-session page: the next start stays there.
    await newSession(page);
    await expect.poll(stored).toBeNull();
    await page.goto('/');
    await expect(page.getByTestId('upload-dragger')).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
  } finally {
    await restore(false);
  }
});
