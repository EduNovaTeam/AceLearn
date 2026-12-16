import { expect, test, type Page } from '@playwright/test';
import { slides, wordLesson } from './office-fixtures';
import { E2E_BASE_URL, resetLearningData, uploadDocument } from './support';

const provider = 'http://127.0.0.1:4010';
const outline = (page: Page) => page.getByTestId('pdf-outline-toggle');
const items = (page: Page) => page.getByTestId('pdf-outline-item');
const search = (page: Page) => page.getByTestId('pdf-find-input').locator('input');
const count = (page: Page) => page.getByTestId('pdf-find-count');
const word = (headings: boolean) => ({
  name: '磁学.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: wordLesson(headings),
});

async function checkToolbar(page: Page) {
  const controls = [outline(page), page.getByTestId('pdf-find-toggle'), page.getByTestId('document-zoom')];
  const [list, find, zoom] = await Promise.all(controls.map(control => control.boundingBox()));
  expect(list!.x + list!.width).toBeLessThan(find!.x);
  expect(find!.x + find!.width).toBeLessThan(zoom!.x);
  await expect(controls[1]).toHaveAccessibleName('在课件中查找');
}

async function current(page: Page) {
  return page.evaluate(() => {
    const [range] = CSS.highlights.get('acelearn-find-current') ?? [];
    if (!(range instanceof Range) || !range.startContainer.isConnected) return null;
    const root = range.startContainer.parentElement!.closest<HTMLElement>('[data-quote-page]')!;
    const box = root.closest('.doc-preview')!.getBoundingClientRect();
    const rect = range.getBoundingClientRect();
    return { text: range.toString(), page: Number(root.dataset.quotePage),
      visible: rect.height > 0 && rect.top >= box.top && rect.bottom <= box.bottom && rect.left >= box.left && rect.right <= box.right
        && !root.closest('.is-hidden, .office-translation') };
  });
}

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
  await page.request.get(`${provider}/reset`);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
});

test('PPTX uses the title rather than drawing order, navigates slides and finds split runs', async ({ page }) => {
  await uploadDocument(page, { name: '磁场.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: slides() });
  await checkToolbar(page);
  await outline(page).click();
  await expect(items(page).locator('span')).toHaveText(['Physics lab', 'Magnetic moment']);
  await expect(items(page).first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(items(page).last()).toBeFocused();
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '1');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  // Search immediately, even while the closed outline is fading out.
  await page.keyboard.press('ControlOrMeta+f');
  await expect(search(page)).toBeFocused();
  await search(page).fill('magnetic');
  await expect(count(page)).toHaveText('2 / 2');
  await expect.poll(() => current(page)).toEqual({ text: 'Magnetic', page: 2, visible: true });
  await search(page).press('Enter');
  await expect.poll(() => current(page)).toEqual({ text: 'Magnetic', page: 1, visible: true });
  await search(page).press('Shift+Enter');
  await expect(count(page)).toHaveText('2 / 2');
  await search(page).press('Escape');
  expect(await page.evaluate(() => CSS.highlights.has('acelearn-find-current') || CSS.highlights.has('acelearn-find'))).toBe(false);
  expect((await (await page.request.get(`${provider}/state`)).json()).requests).toEqual([]);
});

test('Word navigates to a subheading within a long page and matches across differently formatted runs', async ({ page }) => {
  await uploadDocument(page, word(true));
  await checkToolbar(page);
  await outline(page).click();
  await expect(items(page).locator('span')).toHaveText(['开篇', '第二章', '磁通量']);
  const menu = page.getByTestId('pdf-navigation');
  await menu.getByRole('button', { name: '收起「第二章」' }).click();
  await expect(items(page)).toHaveCount(2);
  await menu.getByRole('button', { name: '展开「第二章」' }).click();
  await items(page).last().click();
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  const heading = page.locator('section.docx').last().getByText('磁通量');
  await expect(heading).toBeInViewport();
  await expect.poll(() => heading.evaluate(element => {
    const host = element.closest('.doc-preview')!.getBoundingClientRect(), box = element.getBoundingClientRect();
    return Math.abs((box.top + box.bottom - host.top - host.bottom) / 2);
  })).toBeLessThan(3);
  await outline(page).click();
  await expect(items(page).last()).toBeFocused();
  await page.keyboard.press('Escape');
  await page.getByTestId('pdf-find-toggle').click();
  await search(page).fill('电磁感应');
  await expect(count(page)).toHaveText('2 / 2');
  await expect.poll(() => current(page)).toEqual({ text: '电磁感应', page: 2, visible: true });
  await page.getByTestId('pdf-find-previous').click();
  await expect.poll(() => current(page)).toEqual({ text: '电磁感应', page: 1, visible: true });
  await search(page).fill('不存在的词');
  await expect(count(page)).toHaveText('未找到');
  expect(await current(page)).toBeNull();
});

test('Word without headings has a usable page list', async ({ page }) => {
  await uploadDocument(page, word(false));
  await outline(page).click();
  await expect(items(page).locator('span')).toHaveText(['开篇', '第二章']);
  await items(page).last().click();
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
});

test('Markdown indexes all heading levels independently of explanations and ignores the translated clone', async ({ page }) => {
  const headers = { Origin: E2E_BASE_URL };
  const { settings } = await (await page.request.get('/api/settings')).json();
  const saved = (await (await page.request.get('/api/learning/state')).json()).settings.translation;
  const translation = { showOriginal: false, sourceLanguage: 'en', targetLanguage: 'zh-Hans' };
  try {
    await page.request.put('/api/settings', { headers, data: { reading: { markdownHeadingDepth: 1 } } });
    await page.request.put('/api/learning/settings', { headers, data: { translation } });
    await page.reload();
    const source = ['Opening text', '# Chapter', 'Chapter content', '## Topic', 'Short paragraph', '#### Details',
      'Find the **first** result.', '```js\nconst sample = 42\n```', '# Appendix', 'Second result.'].join('\n\n');
    await uploadDocument(page, { name: 'notes.markdown', mimeType: 'text/markdown', buffer: Buffer.from(source) });
    await checkToolbar(page);
    await outline(page).click();
    await expect(items(page)).toHaveText(['开头', 'Chapter', 'Topic', 'Details', 'Appendix']);
    await items(page).filter({ hasText: 'Details' }).click();
    await expect(page.getByTestId('explanation-title')).toHaveText('「Chapter」讲解');
    await expect(page.getByTestId('document-preview').locator('h4')).toBeInViewport();
    await page.getByTestId('translate-toggle').click();
    await expect(page.getByTestId('office-translation')).toContainText('【译】Details');
    await expect(page.locator('.office-frame.is-hidden')).toHaveCount(1);
    await page.keyboard.press('ControlOrMeta+f');
    await search(page).fill('result');
    await expect(count(page)).toHaveText('1 / 2');
    await expect.poll(() => current(page)).toEqual({ text: 'result', page: 4, visible: true });
    await search(page).fill('first result');
    await expect.poll(() => current(page)).toEqual({ text: 'first result', page: 4, visible: true });
    await search(page).fill('sample');
    await expect.poll(() => current(page)).toEqual({ text: 'sample', page: 4, visible: true });
    await search(page).press('Escape');
    await expect(page.locator('.office-frame.is-hidden')).toHaveCount(1);
    expect((await (await page.request.get('/api/learning/state')).json()).settings.translation).toEqual(translation);
    await page.getByTestId('translate-toggle').click();
  } finally {
    await page.request.put('/api/settings', { headers, data: { reading: settings.reading } });
    await page.request.put('/api/learning/settings', { headers, data: { translation: saved } });
  }
});
