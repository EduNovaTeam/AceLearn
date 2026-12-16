import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { resetLearningData, uploadDocument } from './support';

/** The range must belong to the live PDF.js layer, not the detached copy from before zoom. */
function currentMatch(page: Page) {
  return page.evaluate(() => {
    const highlight = CSS.highlights.get('acelearn-find-current');
    if (!highlight) return null;
    const [range] = highlight;
    if (!(range instanceof Range) || !range.startContainer.isConnected) return null;
    const host = document.querySelector('[data-testid="document-preview"]')!.getBoundingClientRect();
    const rect = range.getBoundingClientRect();
    return {
      text: range.toString(),
      page: range.startContainer.parentElement?.closest<HTMLElement>('.pdf-page')?.dataset.pageNumber,
      visible: rect.height > 0 && rect.top >= host.top && rect.bottom <= host.bottom,
    };
  });
}

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
  await page.request.get('http://127.0.0.1:4010/reset');
  await page.goto('/');
});

test('find in PDF jumps to live text, wraps in both directions and repaints after zoom', async ({ page }) => {
  await uploadDocument(page, {
    name: '查找.pdf', mimeType: 'application/pdf',
    buffer: await lesson(false, 'Find', [[595, 842], [595, 4400], [595, 842]]),
  });
  await page.getByTestId('pdf-find-toggle').click();
  const input = page.getByTestId('pdf-find-input').locator('input');
  const count = page.getByTestId('pdf-find-count');
  await expect(input).toBeFocused();
  await input.fill('leSSon');
  await expect(count).toHaveText('1 / 3');
  await expect.poll(() => currentMatch(page)).toEqual({ text: 'Lesson', page: '1', visible: true });

  await input.press('Shift+Enter');
  await expect(count).toHaveText('3 / 3');
  await expect.poll(() => currentMatch(page)).toEqual({ text: 'Lesson', page: '3', visible: true });
  await input.press('Enter');
  await expect.poll(() => currentMatch(page)).toEqual({ text: 'Lesson', page: '1', visible: true });
  await page.getByTestId('pdf-find-next').click();
  await expect(count).toHaveText('2 / 3');
  await expect.poll(() => currentMatch(page)).toEqual({ text: 'Lesson', page: '2', visible: true });
  await page.getByTestId('pdf-find-previous').click();
  await expect.poll(() => currentMatch(page)).toEqual({ text: 'Lesson', page: '1', visible: true });

  await input.fill('课件示例');
  await expect(count).toHaveText('1 / 3');
  await expect.poll(() => currentMatch(page)).toEqual({ text: '课件示例', page: '1', visible: true });
  const oldText = await page.getByTestId('pdf-text-layer').first().locator('span').first().elementHandle();
  const host = (await page.getByTestId('document-preview').boundingBox())!;
  await page.mouse.move(host.x + host.width / 2, host.y + host.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await expect.poll(() => oldText!.evaluate(node => node.isConnected)).toBe(false);
  await expect.poll(() => currentMatch(page)).toEqual({ text: '课件示例', page: '1', visible: true });
  await input.fill('Formula: x^2 + y^2');
  await expect(count).toHaveText('1 / 1');
  await expect.poll(() => currentMatch(page)).toEqual({ text: 'Formula: x^2 + y^2', page: '3', visible: true });
  await input.press('Escape');
  await expect(page.getByTestId('pdf-find-bar')).toHaveCount(0);
  expect(await page.evaluate(() => CSS.highlights.has('acelearn-find') || CSS.highlights.has('acelearn-find-current'))).toBe(false);

  await page.keyboard.press('ControlOrMeta+f');
  await expect(input).toBeFocused();
  await input.fill('not-in-this-pdf');
  await expect(count).toHaveText('未找到');
  await page.getByTestId('pdf-find-close').click();
  await expect(input).toHaveCount(0);
  expect((await (await page.request.get('http://127.0.0.1:4010/state')).json()).requests).toEqual([]);
});

test('an image-only PDF reports no searchable text and does not request OCR', async ({ page }) => {
  await uploadDocument(page, { name: '扫描件.pdf', mimeType: 'application/pdf', buffer: await lesson(true) });
  await page.getByTestId('pdf-find-toggle').click();
  await page.getByTestId('pdf-find-input').locator('input').fill('lesson');
  await expect(page.getByTestId('pdf-find-count')).toHaveText('无可搜索文字');
  await expect(page.getByTestId('pdf-find-next')).toBeDisabled();
  expect((await (await page.request.get('http://127.0.0.1:4010/state')).json()).requests).toEqual([]);
});
