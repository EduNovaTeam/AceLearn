import { expect, test, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { pageOffsetFromCentre, previewState, resetLearningData, scrollToPage, uploadDocument } from './support';

async function requestCount(page: Page): Promise<number> {
  const response = await page.request.get('http://127.0.0.1:4010/state');
  return (await response.json()).requests.length;
}

/** 三栏各自的左右边界（视口坐标）。 */
async function columns(page: Page) {
  const box = async (testId: string) => (await page.getByTestId(testId).boundingBox())!;
  return { explanation: await box('explanation-slot'), preview: await box('document-preview'), chat: await box('chat-slot') };
}

/** 当前每页的显示宽度（px）。 */
async function pageWidth(page: Page): Promise<number> {
  return Math.round((await page.locator('.pdf-page').first().boundingBox())!.width);
}

test.beforeEach(async ({ page }) => {
  await resetLearningData(page);
  await page.request.get('http://127.0.0.1:4010/reset');
  await page.goto('/');
  await uploadDocument(page, { name: '预览.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Preview') });
});

test('the session shows explanation, preview and chat as split columns; pages fill the preview width and scroll normally', async ({ page }) => {
  // 三栏从左到右：每页讲解 | 文件预览 | 对话，铺满整个高度、彼此相接，不是圆角浮窗。
  const area = (await page.getByTestId('learning-area').boundingBox())!;
  const { explanation, preview, chat } = await columns(page);
  expect(explanation.x).toBeCloseTo(area.x, 0);
  expect(explanation.x + explanation.width).toBeCloseTo(preview.x, 0);
  expect(preview.x + preview.width).toBeCloseTo(chat.x, 0);
  expect(chat.x + chat.width).toBeCloseTo(area.x + area.width, 0);
  for (const testId of ['explanation-panel', 'chat-panel']) {
    const panel = (await page.getByTestId(testId).boundingBox())!;
    expect(panel.y).toBeCloseTo(area.y, 0);
    expect(panel.height).toBeCloseTo(area.height, 0);
    await expect(page.getByTestId(testId)).toHaveCSS('border-top-left-radius', '0px');
    await expect(page.getByTestId(testId)).toHaveCSS('box-shadow', 'none');
  }
  await expect(page.getByTestId('explanation-slot')).toHaveCSS('border-right-width', '1px');
  await expect(page.getByTestId('chat-slot')).toHaveCSS('border-left-width', '1px');
  // 文件名留在会话标签中；阅读工具栏保留缩放百分比。
  await expect(page.locator('.doc-preview-pane')).not.toContainText('预览.pdf');
  await expect(page.getByTestId('document-zoom')).toHaveText('100%');
  await expect(page.getByTestId('page-explanation')).toHaveAttribute('data-page', '1');
  // Page content behind the reading controls should be softened rather than showing through sharply.
  for (const control of [page.locator('.doc-zoom-bubble'), page.getByTestId('page-indicator'), page.getByTestId('translate-control')]) {
    await expect(control).toHaveCSS('background-color', /^rgba\(.*0\.\d+\)$/);
    await expect(control).toHaveCSS('backdrop-filter', /blur\([1-9]/);
    await expect(control).not.toHaveCSS('box-shadow', 'none');
  }

  await expect(page.locator('.pdf-page')).toHaveCount(3);
  const state = await previewState(page);
  const boxes = await page.locator('.pdf-page').evaluateAll(elements => elements.map((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }));
  // 100%：页宽 = 预览宽度减两侧各 24px，页面居中、纵向依次排开。
  for (const box of boxes) {
    expect(box.width).toBeCloseTo(state.width - 48, 0);
    expect(box.x - preview.x).toBeCloseTo(24, 0);
  }
  expect(boxes[1].y).toBeGreaterThanOrEqual(boxes[0].y + boxes[0].height);
  expect(boxes[2].y).toBeGreaterThanOrEqual(boxes[1].y + boxes[1].height);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-mode', 'auto');
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '1');

  // 普通滚轮只滚动，不缩放；横向没有可滚动的内容。
  await page.mouse.move(preview.x + preview.width / 2, preview.y + preview.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => Math.round((await previewState(page)).scrollTop)).toBe(Math.round(state.scrollTop + 300));
  await page.mouse.wheel(600, 0);
  await page.waitForTimeout(100);
  expect(await previewState(page)).toMatchObject({ zoom: 1, scrollLeft: 0 });

  // 首页上方、末页下方留出余量：滚到顶时第 1 页居中，滚到底时最后一页居中，自动聚焦能落到每一页。
  await page.mouse.wheel(0, -5000);
  await expect.poll(async () => Math.abs(await pageOffsetFromCentre(page, 1))).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '1');
  await page.mouse.wheel(0, 20000);
  await expect.poll(async () => Math.abs(await pageOffsetFromCentre(page, 3))).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '3');
  await expect(page.getByTestId('page-explanation')).toHaveAttribute('data-page', '3');

  await expect.poll(() => requestCount(page)).toBe(0);
});

test('ctrl+wheel zooms about the pointer, the percentage resets to 100% and a refresh reopens the focused page', async ({ page }) => {
  await scrollToPage(page, 2);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  const second = page.locator('.pdf-page').nth(1);
  const before = (await second.boundingBox())!;
  // 指针放在第 2 页的 (30%, 40%) 处。
  const px = before.x + before.width * 0.3, py = before.y + before.height * 0.4;
  await page.mouse.move(px, py);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await previewState(page)).zoom).toBeGreaterThan(1);
  await expect(page.getByTestId('document-zoom')).not.toHaveText('100%');

  // 页面按比例放大，指针下仍是页面上的同一点（允许 1px 舍入）。
  const after = (await second.boundingBox())!;
  expect(after.width).toBeGreaterThan(before.width);
  expect(after.height / after.width).toBeCloseTo(before.height / before.width, 3);
  expect(Math.abs(after.x + after.width * 0.3 - px)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.y + after.height * 0.4 - py)).toBeLessThanOrEqual(1);
  // 放大后比预览宽：可以横向滚动。
  const zoomed = await previewState(page);
  expect(await page.getByTestId('document-preview').evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(zoomed.focused).toBe(2);

  await page.getByTestId('document-zoom').click();
  await expect(page.getByTestId('document-zoom')).toHaveText('100%');
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-zoom', '1');
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');

  // 刷新：缩放不保存（回到 100%），打开时回到离开时的聚焦页。
  await page.waitForTimeout(800);
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-zoom', '1');
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  expect(Math.abs(await pageOffsetFromCentre(page, 2))).toBeLessThanOrEqual(1);
  await expect.poll(() => requestCount(page)).toBe(0);
});

test('a PDF without embedded bookmarks offers every physical page from the outline', async ({ page }) => {
  await page.getByTestId('pdf-outline-toggle').click();
  const entries = page.getByTestId('pdf-outline-item');
  await expect(entries).toHaveText(['第 1 页', '第 2 页', '第 3 页']);
  await entries.last().click();
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '3');
  await page.getByTestId('pdf-back').click();
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '1');
});

test('the bottom-left page number jumps to a typed page', async ({ page }) => {
  const indicator = page.getByTestId('page-indicator');
  await expect(indicator.getByTestId('page-indicator-total')).toHaveText('/ 3');
  await indicator.getByTestId('page-indicator-current').click();
  const input = indicator.locator('[data-testid="page-indicator-input"] input');
  await expect(input).toBeFocused();
  await input.fill('3');
  await input.press('Enter');
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '3');
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-mode', 'auto');
  await expect(indicator.getByTestId('page-indicator-current')).toHaveText('3');
  await expect.poll(async () => Math.abs(await pageOffsetFromCentre(page, 3))).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('page-explanation')).toHaveAttribute('data-page', '3');
});

test('dragging or collapsing the side columns never rescales the pages; the percentage is recomputed for the new width', async ({ page }) => {
  await scrollToPage(page, 2);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  const area = (await page.getByTestId('learning-area').boundingBox())!;
  const before = await columns(page);
  const width = await pageWidth(page);

  // 拖讲解栏分隔线加宽 80px：预览区变窄，页面大小不变，百分比按新的铺满宽度重新计算。
  const separator = page.getByTestId('explanation-slot').getByRole('separator');
  const grip = (await separator.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 300);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 80, grip.y + 300, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await columns(page)).preview.width)).toBe(Math.round(before.preview.width - 80));
  expect(await pageWidth(page)).toBe(width);
  // 预览区变窄、页宽不变 ⇒ 百分比变大。
  const narrowed = await previewState(page);
  await expect(page.getByTestId('document-zoom')).toHaveText(`${Math.round((width / Math.max(120, narrowed.width - 48)) * 100)}%`);
  expect(Math.round((width / Math.max(120, narrowed.width - 48)) * 100)).toBeGreaterThan(100);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  await separator.dblclick();
  await expect.poll(async () => Math.round((await columns(page)).preview.width)).toBe(Math.round(before.preview.width));

  // 收起按钮在分隔线一侧的顶部：讲解栏在右上角，对话栏在左上角。
  const explanationBox = (await page.getByTestId('explanation-panel').boundingBox())!;
  const explanationButton = (await page.getByTestId('explanation-collapse').boundingBox())!;
  expect(explanationBox.x + explanationBox.width - (explanationButton.x + explanationButton.width)).toBeLessThanOrEqual(12);
  const chatBox = (await page.getByTestId('chat-panel').boundingBox())!;
  const chatButton = (await page.getByTestId('chat-collapse').boundingBox())!;
  expect(chatButton.x - chatBox.x).toBeLessThanOrEqual(12);
  expect(chatButton.y - chatBox.y).toBeLessThanOrEqual(12);

  // 收起成 44px 竖栏：预览区变宽，页面仍不缩放，百分比继续按更宽的预览区变小。
  await page.getByTestId('explanation-collapse').click();
  await expect.poll(async () => Math.round((await columns(page)).explanation.width)).toBe(44);
  await expect(page.getByTestId('explanation-expand')).toBeVisible();
  await page.getByTestId('chat-collapse').click();
  await expect.poll(async () => Math.round((await columns(page)).chat.width)).toBe(44);
  await expect(page.getByTestId('chat-expand')).toBeVisible();
  await expect.poll(async () => Math.round((await columns(page)).preview.width)).toBe(Math.round(area.width - 88));
  expect(await pageWidth(page)).toBe(width);
  const collapsed = await previewState(page);
  await expect(page.getByTestId('document-zoom')).toHaveText(`${Math.round((width / Math.max(120, collapsed.width - 48)) * 100)}%`);
  expect(Math.round((width / Math.max(120, collapsed.width - 48)) * 100)).toBeLessThan(Math.round((width / Math.max(120, narrowed.width - 48)) * 100));
  // 宽度变化中保持视图中心所在的页：聚焦页仍是第 2 页。
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  expect(Math.abs(await pageOffsetFromCentre(page, 2))).toBeLessThanOrEqual(2);

  // 点击百分比：按当前（更宽的）预览区重新适配为 100%。
  await page.getByTestId('document-zoom').click();
  const state = await previewState(page);
  await expect.poll(() => pageWidth(page)).toBe(Math.round(state.width - 48));
  await expect(page.getByTestId('document-zoom')).toHaveText('100%');

  // 收起状态写进本地设置，刷新后保持。
  await page.waitForTimeout(300);
  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('explanation-panel')).toHaveClass(/collapsed/);
  await expect(page.getByTestId('chat-panel')).toHaveClass(/collapsed/);

  await page.getByTestId('explanation-expand').click();
  await page.getByTestId('chat-expand').click();
  await expect.poll(async () => Math.round((await columns(page)).preview.width)).toBe(Math.round(before.preview.width));
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
});

test('the focus ring follows the centre automatically, a page click pins it and the margin restores it', async ({ page }) => {
  await scrollToPage(page, 2);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-mode', 'auto');
  await expect.poll(() => page.getByTestId('page-focus').getAttribute('data-page')).toBe('2');
  expect(await page.getByTestId('document-preview').getAttribute('data-focused-page')).toBe('2');

  // 点页面 = 手动聚焦该页，讲解栏跟着换页。
  const first = (await page.locator('.pdf-page').first().boundingBox())!;
  await page.mouse.click(first.x + first.width / 2, first.y + first.height - 20);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-mode', 'manual');
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '1');
  await expect(page.getByTestId('page-explanation')).toHaveAttribute('data-page', '1');

  // 点页面两侧的空白 = 回到自动聚焦，离中线最近的页再次成为聚焦页。
  const preview = (await page.getByTestId('document-preview').boundingBox())!;
  await page.mouse.click(preview.x + 8, preview.y + preview.height / 2);
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-mode', 'auto');
  await expect(page.getByTestId('page-focus')).toHaveAttribute('data-page', '2');
  await expect.poll(() => requestCount(page)).toBe(0);
});
