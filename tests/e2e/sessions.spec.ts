import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { E2E_BASE_URL, menuItem, openSessionMenu, resetLearningData, sessionRow, uploadDocument } from './support';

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

test('renames a session inline and deletes the open one only after confirmation, landing on the upload page', async ({ page }) => {
  await uploadDocument(page, { name: 'Alpha.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Rename') });
  const url = page.url();
  await expect(sessionRow(page, 'Alpha.pdf')).toHaveClass(/active/);

  // 行内重命名：输入框直接出现在会话行里，Enter 保存。
  await openSessionMenu(page, 'Alpha.pdf');
  await menuItem(page, '修改名称').click();
  const rename = page.getByRole('textbox', { name: '会话名称' });
  await expect(rename).toBeVisible();
  await rename.fill('信号学习');
  await rename.press('Enter');
  await expect(sessionRow(page, '信号学习')).toBeVisible();
  await expect(sessionRow(page, 'Alpha.pdf')).toHaveCount(0);
  // 当前会话在侧栏高亮并随重命名更新（预览上不再显示会话名）。
  await expect(sessionRow(page, '信号学习')).toHaveClass(/active/);

  await page.reload();
  await expect(page).toHaveURL(url);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(sessionRow(page, '信号学习')).toHaveClass(/active/);

  // 两步删除：第一次只把菜单项变成「确认删除」，会话和路由都不变。
  await openSessionMenu(page, '信号学习');
  await menuItem(page, '删除会话').click();
  await expect(menuItem(page, '确认删除')).toBeVisible();
  await expect(sessionRow(page, '信号学习')).toBeVisible();
  await expect(page).toHaveURL(url);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');

  await menuItem(page, '确认删除').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('upload-dragger')).toBeVisible();
  await expect(page.getByTestId('session-row')).toHaveCount(0);
  await expect(page.getByText('暂无会话')).toBeVisible();
  expect((await provider(page)).requests).toHaveLength(0);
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

  // 删除非当前会话：留在 Alpha 的 /read/<id>，只少掉 Beta 那一行。
  await openSessionMenu(page, 'Beta.pdf');
  await menuItem(page, '删除会话').click();
  await menuItem(page, '确认删除').click();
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

test('switching sessions stops and saves the streaming answer of the old session', async ({ page }) => {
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
  await expect.poll(async () => (await provider(page)).aborted).toBeGreaterThan(0);
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(sessionRow(page, 'Alpha.pdf')).toHaveClass(/active/);
  await expect(page.getByTestId('message')).toHaveCount(0);
  // 会话转换期间侧栏整体置灰；等 Alpha 打开完成再切回 Beta。
  await expect(sessionRow(page, 'Beta.pdf')).not.toHaveClass(/disabled/);

  await sessionRow(page, 'Beta.pdf').click();
  await expect(page).toHaveURL(betaUrl);
  const answer = page.locator('[data-testid="message"].assistant').first();
  await expect(answer).toHaveAttribute('data-status', 'stopped');
  await expect(answer).toContainText('部分回答');
  await expect(page.getByText('已停止', { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('[data-testid="message"].assistant').first()).toHaveAttribute('data-status', 'stopped');
  await expect(page.locator('[data-testid="message"].assistant').first()).toContainText('部分回答');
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

  await page.getByTestId('sidebar-search').click();
  const input = page.getByTestId('session-search-input');
  await expect(input).toBeFocused();
  const results = page.getByTestId('session-search-result');
  // 空查询列出最近会话（最新在前）。
  await expect(results).toHaveCount(2);
  await expect(results.first()).toContainText('Beta.pdf');
  await expect(results.nth(1)).toContainText('2 条消息');

  // 按对话内容命中，显示带高亮的片段。
  await input.fill('能量');
  await expect(results).toHaveCount(1);
  await expect(results.first().locator('.search-row-snippet mark.search-hit')).toHaveText('能量');
  await input.fill('不存在的内容');
  await expect(page.getByText('未找到匹配的会话')).toBeVisible();

  // 按名称命中，回车 / 点击打开对应会话。
  await input.fill('alpha');
  await expect(results).toHaveCount(1);
  await expect(results.first().locator('.search-row-title mark.search-hit')).toHaveText('Alpha');
  await results.first().click();
  await expect(page).toHaveURL(alphaUrl);
  await expect(sessionRow(page, 'Alpha.pdf')).toHaveClass(/active/);
  await expect(input).toBeHidden();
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
