import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { closeAuxiliary, openSettings, resetLearningData, uploadDocument } from './support';

/**
 * Learning memory with the model stand-in: on 「记住偏好」/「记住进度」 the stand-in calls profile_remember /
 * memory_save in the first step of the question tool loop (only when the tool is offered), then answers.
 */
type ProviderRequest = { tools?: { function?: { name?: string } }[]; messages: { role: string }[] };

async function providerRequests(page: Page): Promise<ProviderRequest[]> {
  return (await (await page.request.get('http://127.0.0.1:4010/state')).json()).requests;
}

const toolNames = (request: ProviderRequest) => (request.tools ?? []).map(tool => tool.function?.name ?? '').sort();

async function setCapabilities(page: Page, capabilities: Record<string, boolean>) {
  const response = await page.request.put('/api/settings', { data: { capabilities }, headers: { Origin: new URL(page.url()).origin } });
  expect(response.ok()).toBe(true);
}

async function ask(page: Page, question: string) {
  const answers = page.locator('[data-testid="message"].assistant');
  const before = await answers.count();
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill(question);
  await input.press('Enter');
  await expect(answers.nth(before)).toHaveAttribute('data-status', 'completed', { timeout: 15_000 });
}

test.beforeEach(async ({ page }) => {
  await page.request.get('http://127.0.0.1:4010/reset');
  await page.goto('/');
  await resetLearningData(page);
  await setCapabilities(page, { memory: true, personalization: true });
  await page.goto('/');
});

test.afterEach(async ({ page }) => {
  await setCapabilities(page, { memory: true, personalization: true });
});

test('the model saves a preference and a progress note through its tools; both show up in 学习记忆', async ({ page }) => {
  await uploadDocument(page, { name: '记忆.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Memory') });

  await ask(page, '记住偏好：以后讲解多举生活中的例子');
  const [first, second] = (await providerRequests(page)).slice(-2);
  expect(toolNames(first)).toEqual(['memory_forget', 'memory_recall', 'memory_save', 'memory_update', 'profile_forget', 'profile_recall', 'profile_remember', 'read_pages']);
  expect(toolNames(second)).toEqual([]);
  expect(second.messages.at(-1)?.role).toBe('tool');

  // 关闭课件不会删除跨会话记忆，重复运行时必须识别本次真实写入的片段。
  const progress = `用户正在复习第 2 页的推导过程（${randomUUID()}）`;
  await ask(page, `记住进度：${progress}`);

  const settings = await openSettings(page, 'memory');
  await expect(settings.getByTestId('memory-fact-row').filter({ hasText: '用户希望讲解时多举生活中的例子' })).toBeVisible();
  await expect(settings.getByTestId('memory-chunk-row').filter({ hasText: progress })).toBeVisible();
});

test('turning memory off removes the write tools; turning personalization off removes the recall tools', async ({ page }) => {
  await uploadDocument(page, { name: '开关.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Switches') });

  const settings = await openSettings(page, 'memory');
  await settings.getByTestId('settings-memory-enabled').click();
  await expect.poll(async () => (await (await page.request.get('/api/settings')).json()).settings.capabilities.memory).toBe(false);
  await closeAuxiliary(settings);
  await ask(page, '记住偏好：只用英文回答');
  expect(toolNames((await providerRequests(page)).at(-1)!)).toEqual(['memory_recall', 'profile_recall', 'read_pages']);

  const reopened = await openSettings(page, 'memory');
  await reopened.getByTestId('settings-personalization-enabled').click();
  await expect.poll(async () => (await (await page.request.get('/api/settings')).json()).settings.capabilities.personalization).toBe(false);
  await closeAuxiliary(reopened);
  await ask(page, '这一页讲了什么？');
  expect(toolNames((await providerRequests(page)).at(-1)!)).toEqual(['read_pages']);
});
