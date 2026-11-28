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

test('the left panel follows the focused page and explains it from its own button', async ({ page }) => {
  await page.request.get('http://127.0.0.1:4010/feedback');
  await uploadDocument(page, { name: '跟随.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Follow') });

  await scrollToPage(page, 2);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  await expect(panel(page)).toHaveAttribute('data-page', '2');
  await page.getByTestId('explanation-start').click();
  await expect(panel(page).getByTestId('explanation-spinner')).toBeVisible();

  // 讲解第 2 页时滚到第 3 页：讲解区换成第 3 页（未讲解，入口禁用），并提示第 2 页仍在生成。
  await scrollToPage(page, 3);
  await expect(panel(page)).toHaveAttribute('data-page', '3');
  await expect(page.getByTestId('explanation-start')).toBeDisabled();
  const elsewhere = page.getByTestId('explanation-elsewhere');
  await expect(elsewhere).toContainText('第 2 页讲解生成中');
  // 点提示回到第 2 页。
  await elsewhere.click();
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  await expect(panel(page)).toHaveAttribute('data-page', '2');
  await expect(panel(page).getByTestId('explanation-message')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
  await expect(page.getByTestId('explanation-elsewhere')).toHaveCount(0);

  // 第 1 页仍是空的；讲解 2 次后各页互不覆盖。
  await scrollToPage(page, 1);
  await expect(panel(page)).toHaveAttribute('data-page', '1');
  await expect(page.getByTestId('explanation-empty')).toBeVisible();
  await page.getByTestId('explanation-start').click();
  await expect(panel(page).getByTestId('explanation-message')).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
  await scrollToPage(page, 2);
  await expect(panel(page)).toHaveAttribute('data-page', '2');
  await expect(panel(page).getByTestId('explanation-message')).toHaveCount(1);

  await expect(page.getByTestId('message')).toHaveCount(0);
  const state = await provider(page);
  expect(state.requests).toHaveLength(2);
  expect(state.requests.every(request => lastText(request).trimEnd().endsWith('讲解本页'))).toBe(true);
  expect(lastText(state.requests[0])).toContain('【课件材料：第 2 页】');
  expect(lastText(state.requests[1])).toContain('【课件材料：第 1 页】');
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
