import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { E2E_BASE_URL, resetLearningData, uploadDocument } from './support';

const PROVIDER_URL = 'http://127.0.0.1:4010';
/** Writes must come from the app's own origin (the server rejects foreign Origins). */
const SAME_ORIGIN = { Origin: E2E_BASE_URL };

/** 模型替身收到的翻译请求（每次一页）的文本块。 */
async function translationRequests(page: Page): Promise<string[][]> {
  const { requests } = await (await page.request.get(`${PROVIDER_URL}/state`)).json();
  return requests
    .filter((request: { messages: { role: string; content: string }[] }) => request.messages[0]?.content.includes?.('课件翻译引擎'))
    .map((request: { messages: { role: string; content: string }[] }) => JSON.parse(request.messages.at(-1)!.content).blocks);
}

function translatedPage(page: Page, pageNumber: number) {
  return page.locator(`.pdf-page[data-page-number="${pageNumber}"] [data-testid="pdf-translation-layer"]`);
}

test.beforeEach(async ({ page }) => {
  await page.request.get(`${PROVIDER_URL}/reset`);
  await resetLearningData(page);
  const saved = await page.request.put('/api/learning/settings', { headers: SAME_ORIGIN, data: {
    translation: { showOriginal: true, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' },
  } });
  expect(saved.ok()).toBe(true);
  await page.goto('/');
});

test('the bottom-right button shows the translation beside the original, then in its place, and reuses finished pages', async ({ page }) => {
  await uploadDocument(page, { name: '翻译.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Translate') });
  const toggle = page.getByTestId('translate-toggle');
  await expect(toggle).toBeEnabled();
  const single = (await page.locator('.pdf-page').first().boundingBox())!;

  // 展示原文：两列，左原件、右译文，两列加 16px 间距占原来一页的宽度。
  await toggle.click();
  await expect(page.locator('.pdf-page.is-translation')).toHaveCount(3);
  await expect(page.locator('.pdf-page.is-translation[data-page-number="1"] [data-testid="pdf-translation-layer"]'))
    .toContainText('【译】Lesson Translate - Page 1');
  const original = (await page.locator('.pdf-page:not(.is-translation)').first().boundingBox())!;
  const twin = (await page.locator('.pdf-page.is-translation').first().boundingBox())!;
  expect(original.width).toBeCloseTo((single.width - 16) / 2, 0);
  expect(twin.x).toBeCloseTo(original.x + original.width + 16, 0);
  expect(twin.y).toBeCloseTo(original.y, 0);
  // 已是简体中文的标题不送去翻译。
  const sent = await translationRequests(page);
  expect(sent.find(blocks => blocks.includes('Lesson Translate - Page 1'))).toEqual(['Lesson Translate - Page 1', 'Definitions: x and y']);
  expect(sent.flat().some(block => block.includes('课件示例'))).toBe(false);

  // 悬停展开选项：关闭「展示原文」后译文覆盖在原文位置，设置保存到服务端。
  await toggle.hover();
  await expect(page.getByTestId('translate-options')).toBeVisible();
  await page.getByTestId('translate-show-original').click();
  await expect(page.locator('.pdf-page.is-translation')).toHaveCount(0);
  await expect(page.locator('.pdf-page:not(.is-translation)[data-page-number="1"] [data-testid="pdf-translation-layer"]'))
    .toContainText('【译】Definitions: x and y');
  expect(Math.round((await page.locator('.pdf-page').first().boundingBox())!.width)).toBe(Math.round(single.width));
  // The setting is written in the background after the layout switches, so wait for it.
  await expect.poll(async () => (await (await page.request.get('/api/learning/state')).json()).settings.translation)
    .toEqual({ showOriginal: false, sourceLanguage: 'auto', targetLanguage: 'zh-Hans' });

  // 隐藏再显示：已译的页直接显示，不再请求。
  const requested = (await translationRequests(page)).length;
  await page.mouse.move(10, 10);
  await toggle.click();
  await expect(translatedPage(page, 1)).toHaveCount(0);
  await toggle.click();
  await expect(translatedPage(page, 1)).toContainText('【译】Lesson Translate - Page 1');
  // 刷新后再打开：服务端缓存直接返回译文，模型不再被调用。
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('translate-toggle').click();
  await expect(translatedPage(page, 1)).toContainText('【译】Lesson Translate - Page 1');
  expect((await translationRequests(page)).length).toBe(requested);
});

test('text selected in the translation is quoted as the translation', async ({ page }) => {
  await uploadDocument(page, { name: '翻译引用.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Quote') });
  await page.getByTestId('translate-toggle').click();
  const block = page.locator('.pdf-page.is-translation[data-page-number="1"] .pdf-translation-text', { hasText: 'Definitions' });
  await expect(block).toBeVisible();
  const box = (await block.boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.getByTestId('quote-selection').click();
  // 拖动从块内 2px 起，可能越过全角「【」；「译】」只出现在译文里。
  await expect(page.getByTestId('quote-chip')).toContainText('译】Definitions');
});

test('a courseware without extractable text cannot be translated', async ({ page }) => {
  await uploadDocument(page, { name: '扫描.pdf', mimeType: 'application/pdf', buffer: await lesson(true, 'Scan') });
  await expect(page.getByTestId('translate-toggle')).toBeDisabled();
  await page.getByTestId('translate-unavailable').hover();
  await expect(page.getByText('文件中无可翻译内容')).toBeVisible();
  expect(await translationRequests(page)).toEqual([]);
});
