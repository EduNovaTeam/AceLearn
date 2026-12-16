import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { resetLearningData, scrollToPage, uploadDocument } from './support';

const panel = (page: Page) => page.getByTestId('page-explanation');

async function provider(page: Page): Promise<{ requests: { messages: { content: unknown }[] }[] }> {
  const response = await page.request.get('http://127.0.0.1:4010/state');
  return response.json();
}

/** 讲解请求的本轮 user 消息：[课件材料 …, 讲解本页] 文字 + 当前页截图。 */
function lastText(request: { messages: { content: unknown }[] }): string {
  const content = request.messages.at(-1)?.content;
  return typeof content === 'string' ? content
    : (content as { type: string; text?: string }[]).filter(part => part.type === 'text').map(part => part.text).join('\n');
}

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
  await page.request.get('http://127.0.0.1:4010/reset');
  await page.goto('/');
});

test('keeps the explanation through a continuation and saves it as a single completed answer', async ({ page }) => {
  await page.request.get(`http://127.0.0.1:4010/explanation?mode=${encodeURIComponent('分段续写')}`);
  await uploadDocument(page, { name: '续写.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Continue') });
  await page.locator('.pdf-page').first().hover();
  await page.getByTestId('explain-page').click();
  const answer = panel(page).getByTestId('explanation-message');
  await expect(answer).toHaveAttribute('data-status', 'completed');
  await expect(answer).toContainText('甲段乙段');
  await page.reload();
  await expect(answer).toHaveAttribute('data-status', 'completed');
  await expect(answer).toContainText('甲段乙段');
});

test('hovering a page explains it into the left panel: spinner, content, kept after a refresh', async ({ page }) => {
  // 让替身等待首 token，才能观察到讲解区中央的 spinner。
  await page.request.get('http://127.0.0.1:4010/feedback');
  await uploadDocument(page, { name: '讲解.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Explain') });
  await expect(panel(page)).toHaveAttribute('data-page', '1');
  await expect(page.getByTestId('explanation-title')).toHaveText('第 1 页讲解');
  await expect(page.getByTestId('explanation-empty')).toContainText('这一页还没有讲解');

  await page.locator('.pdf-page').first().hover();
  const explain = page.getByTestId('explain-page');
  await expect(explain).toBeVisible();
  await expect(explain).toHaveText('讲解本页');
  await explain.click();

  await expect(panel(page)).toHaveAttribute('aria-busy', 'true');
  await expect(panel(page).getByTestId('explanation-spinner')).toBeVisible();
  await expect(panel(page).getByTestId('explanation-message')).toHaveCount(0);
  // 讲解中折叠的讲解栏竖条上显示生成中徽标。
  await page.getByTestId('explanation-collapse').click();
  await expect(page.getByRole('status', { name: '讲解生成中' })).toBeVisible();
  await page.getByTestId('explanation-expand').click();

  // 首个 token 到达后 spinner 消失，正文出现在讲解区；已讲解的页不再悬停出「讲解本页」。
  const message = panel(page).getByTestId('explanation-message');
  await expect(message).toContainText('本页主题', { timeout: 15_000 });
  await expect(message).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
  await expect(panel(page).getByTestId('explanation-spinner')).toHaveCount(0);
  await page.locator('.pdf-page').first().hover();
  await expect(page.getByTestId('explain-page')).toHaveCount(0);
  // 讲解不进右侧对话。
  await expect(page.getByTestId('message')).toHaveCount(0);

  const state = await provider(page);
  expect(state.requests).toHaveLength(1);
  expect(lastText(state.requests[0]).trimEnd().endsWith('讲解本页')).toBe(true);
  expect(lastText(state.requests[0])).toContain('【课件材料：第 1 页】');

  // 刷新后讲解仍在，且没有重新请求模型。
  const text = await message.innerText();
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(panel(page).getByTestId('explanation-message')).toContainText(text.split('\n')[0]);
  expect((await provider(page)).requests).toHaveLength(1);
});

test('the left panel follows the focused page; several pages are explained at once, also from the page list', async ({ page }) => {
  await page.request.get('http://127.0.0.1:4010/feedback');
  await uploadDocument(page, { name: '跟随.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Follow') });

  await scrollToPage(page, 2);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  await expect(panel(page)).toHaveAttribute('data-page', '2');
  await page.getByTestId('explanation-start').click();
  await expect(panel(page).getByTestId('explanation-spinner')).toBeVisible();

  // 讲解第 2 页时滚到第 3 页：讲解区换成第 3 页，它也可以同时讲解；不再提示别的页在生成。
  await scrollToPage(page, 3);
  await expect(panel(page)).toHaveAttribute('data-page', '3');
  await expect(page.getByTestId('explanation-elsewhere')).toHaveCount(0);
  await expect(page.getByTestId('explanation-start')).toBeEnabled();
  await page.getByTestId('explanation-start').click();
  await expect(panel(page).getByTestId('explanation-spinner')).toBeVisible();

  // 右上角的页面列表：讲解中的页转圈，没有讲解的页置灰并提供生成。
  await page.getByTestId('explanation-pages').click();
  const items = page.getByTestId('explanation-page-item');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toHaveAttribute('data-state', 'none');
  await expect(items.nth(1)).toHaveAttribute('data-state', 'busy');
  await expect(items.nth(2)).toHaveAttribute('data-state', 'busy');
  await expect(items.nth(2)).toHaveClass(/is-current/);
  await expect(items.nth(2)).toHaveCSS('outline-width', '1px');
  // 第 1 页从列表生成：三页同时在讲。
  await items.nth(0).getByTestId('explanation-page-action').click();
  await expect(items.nth(0)).toHaveAttribute('data-state', 'busy');
  await expect.poll(async () => (await provider(page)).requests.length).toBe(3);
  for (const index of [0, 1, 2]) await expect(items.nth(index)).toHaveAttribute('data-state', 'done', { timeout: 15_000 });

  // 点列表里的页名回到第 2 页；各页的讲解互不覆盖。
  await items.nth(1).locator('.page-menu-label').click();
  await expect(page.getByTestId('explanation-page-menu')).toBeHidden();
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  await expect(panel(page)).toHaveAttribute('data-page', '2');
  await expect(panel(page).getByTestId('explanation-message')).toHaveCount(1);
  await expect(panel(page).getByTestId('explanation-message')).toHaveAttribute('data-status', 'completed');

  // 已有讲解的页从列表重新生成：旧讲解保留为正式版本，新的一份生成后替换它。
  await page.getByTestId('explanation-pages').click();
  await items.nth(1).getByTestId('explanation-page-action').click();
  await expect(items.nth(1)).toHaveAttribute('data-state', 'busy');
  await expect(items.nth(1)).toHaveAttribute('data-state', 'done', { timeout: 15_000 });
  // Esc 关闭列表。
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('explanation-page-menu')).toBeHidden();

  await expect(page.getByTestId('message')).toHaveCount(0);
  const state = await provider(page);
  expect(state.requests).toHaveLength(4);
  expect(state.requests.every(request => lastText(request).trimEnd().endsWith('讲解本页'))).toBe(true);
  expect(state.requests.map(request => /【课件材料：第 (\d) 页】/.exec(lastText(request))?.[1])).toEqual(['2', '3', '1', '2']);
});

test('explaining a page while the explanation panel is collapsed opens it on that page', async ({ page }) => {
  await uploadDocument(page, { name: '收起讲解.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Collapsed') });
  await page.getByTestId('explanation-collapse').click();
  await expect(page.getByTestId('explanation-panel')).toHaveClass(/collapsed/);

  // 悬停第 2 页点「讲解本页」：讲解栏展开并显示第 2 页。
  await page.locator('.pdf-page').nth(1).hover();
  await page.getByTestId('explain-page').click();
  await expect(page.getByTestId('explanation-panel')).not.toHaveClass(/collapsed/);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  await expect(panel(page)).toHaveAttribute('data-page', '2');
  await expect(panel(page).getByTestId('explanation-message')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
});
