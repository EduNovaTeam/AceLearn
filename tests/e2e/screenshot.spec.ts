import { expect, test, type Locator, type Page } from '@playwright/test';
import { lesson } from './fixtures';
import { quotePageText, resetLearningData, uploadDocument } from './support';

type Part = { type: string; text?: string; image_url?: { url: string } };
interface CaptureCall { rect: { x: number; y: number; width: number; height: number }; overlayVisible: boolean }

async function provider(page: Page): Promise<{ requests: { messages: { role: string; content: string | Part[] }[] }[] }> {
  return (await page.request.get('http://127.0.0.1:4010/state')).json();
}

/**
 * Stand-in for the desktop app's preload bridge (window.deckrush.captureRegion): answers with a solid PNG of the
 * requested size and records each request, including whether the overlay was still showing at that moment.
 * The real bridge (Electron capturePage) is covered by tests/main/capture.test.ts.
 */
async function installCaptureBridge(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const calls: unknown[] = [];
    Reflect.set(window, '__captures', calls);
    Reflect.set(window, 'deckrush', {
      async captureRegion(rect: { x: number; y: number; width: number; height: number }) {
        const overlay = document.querySelector('[data-testid="screenshot-overlay"]');
        calls.push({ rect, overlayVisible: !!overlay && getComputedStyle(overlay).opacity !== '0' });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(rect.width);
        canvas.height = Math.round(rect.height);
        const context = canvas.getContext('2d')!;
        context.fillStyle = '#2f6bff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        const { promise, resolve, reject } = Promise.withResolvers<Blob>();
        canvas.toBlob(value => (value ? resolve(value) : reject(new Error('toBlob'))), 'image/png');
        return { mediaType: 'image/png', data: new Uint8Array(await (await promise).arrayBuffer()) };
      },
    });
  });
}

function captures(page: Page): Promise<CaptureCall[]> {
  return page.evaluate(() => {
    const calls: CaptureCall[] = Reflect.get(window, '__captures');
    return calls;
  });
}

/** Drags a frame inside the learning area, `from`/`to` relative to its top left corner. */
async function frame(page: Page, from: [number, number], to: [number, number]): Promise<{ x: number; y: number }> {
  const area = (await page.getByTestId('learning-area').boundingBox())!;
  await page.mouse.move(area.x + from[0], area.y + from[1]);
  await page.mouse.down();
  await page.mouse.move(area.x + to[0], area.y + to[1], { steps: 4 });
  await page.mouse.up();
  return { x: area.x, y: area.y };
}
const loadedWidth = (image: Locator) => image.evaluate((element: HTMLImageElement) => (element.complete ? element.naturalWidth : 0));

test.beforeEach(async ({ page }) => {
  await page.request.get('http://127.0.0.1:4010/reset');
  await resetLearningData(page);
  await installCaptureBridge(page);
  await page.goto('/');
});

test('the screenshot button frames part of the learning area and sends it with the question; it survives a refresh', async ({ page }) => {
  await uploadDocument(page, { name: '截图.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Shot') });
  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('截图里是什么？');

  const button = page.getByTestId('composer-capture');
  await expect(button).toBeEnabled();
  // Icon only, on the left of the input box.
  await expect(button).toHaveText('');
  expect((await button.boundingBox())!.x).toBeLessThan((await input.boundingBox())!.x);
  await button.click();
  const overlay = page.getByTestId('screenshot-overlay');
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText('按住拖动，框选要截图的区域');

  const origin = await frame(page, [100, 80], [300, 200]);
  await expect(page.getByTestId('screenshot-size')).toHaveText('200 × 120');
  await expect(page.getByTestId('screenshot-confirm')).toBeVisible();
  // Enter confirms the frame; it never sends the draft in the input box.
  await page.keyboard.press('Enter');
  await expect(overlay).toHaveCount(0);
  const [call] = await captures(page);
  expect(call.overlayVisible).toBe(false);
  expect(call.rect).toEqual({ x: origin.x + 100, y: origin.y + 80, width: 200, height: 120 });
  expect((await provider(page)).requests).toHaveLength(0);
  await expect(input).toHaveValue('截图里是什么？');

  const chip = page.getByTestId('pending-quotes').getByTestId('screenshot-chip');
  await expect(chip).toHaveCount(1);
  await expect.poll(() => loadedWidth(chip.locator('img'))).toBe(200);

  await input.press('Enter');
  await expect.poll(async () => (await provider(page)).requests.length).toBe(1);
  const user = (await provider(page)).requests[0].messages.filter(message => message.role === 'user').at(-1)!;
  const parts = typeof user.content === 'string' ? [] : user.content;
  const images = parts.filter(part => part.type === 'image_url').map(part => part.image_url!.url);
  expect(images).toHaveLength(2);
  expect(images[1]).toMatch(/^data:image\/png;base64,/);
  expect(parts.filter(part => part.type === 'text').map(part => part.text).join('\n')).toContain('【用户截图：截图 1 见图片 2】');
  await expect(chip).toHaveCount(0);

  const sent = page.locator('[data-testid="message"].user').first().getByTestId('message-screenshot');
  await expect(sent).toHaveCount(1);
  await expect(page.locator('[data-testid="message"].assistant').first()).toHaveAttribute('data-status', 'completed');

  await page.reload();
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
  await expect.poll(() => loadedWidth(page.getByTestId('message-screenshot').locator('img'))).toBe(200);
});

test('Esc closes the overlay, an unsent screenshot can be removed, and the button follows the question model\'s image input', async ({ page }) => {
  await uploadDocument(page, { name: '移除截图.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Remove') });
  const button = page.getByTestId('composer-capture');

  await button.click();
  await expect(page.getByTestId('screenshot-overlay')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('screenshot-overlay')).toHaveCount(0);
  expect(await captures(page)).toEqual([]);

  await page.keyboard.press('ControlOrMeta+Shift+s');
  await expect(page.getByTestId('screenshot-overlay')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+n');
  await page.keyboard.press('ControlOrMeta+e');
  await page.keyboard.press('ControlOrMeta+Shift+t');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('screenshot-overlay')).toHaveCount(0);
  await expect(page.getByTestId('explanation-empty')).toBeVisible();
  await expect(page.getByTestId('translate-toggle')).toHaveAttribute('aria-pressed', 'false');

  // A narrow frame in the top right corner: its size label stays whole inside the learning area.
  await button.click();
  const area = (await page.getByTestId('learning-area').boundingBox())!;
  await frame(page, [area.width - 40, 1], [area.width - 1, 40]);
  const size = (await page.getByTestId('screenshot-size').boundingBox())!;
  expect(size.y).toBeGreaterThanOrEqual(area.y);
  expect(size.x).toBeGreaterThanOrEqual(area.x);
  expect(size.x + size.width).toBeLessThanOrEqual(area.x + area.width + 0.5);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('screenshot-overlay')).toHaveCount(0);

  await button.click();
  await frame(page, [120, 120], [260, 220]);
  await page.getByTestId('screenshot-confirm').click();
  const chip = page.getByTestId('screenshot-chip');
  await expect(chip).toHaveCount(1);
  const url = await chip.locator('img').getAttribute('src');
  await chip.getByRole('button', { name: '移除截图' }).click();
  await expect(chip).toHaveCount(0);
  await expect.poll(async () => (await page.request.get(url!)).status()).toBe(404);

  const origin = { Origin: new URL(page.url()).origin };
  const { settings } = await (await page.request.get('/api/settings')).json();
  try {
    const textOnly = settings.models.map((row: Record<string, unknown>) => ({ ...row, imageInput: false }));
    expect((await page.request.put('/api/settings', { data: { models: textOnly }, headers: origin })).ok()).toBe(true);
    await page.reload();
    await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');
    await expect(button).toBeDisabled();
    await page.keyboard.press('ControlOrMeta+Shift+s');
    await expect(page.locator('.n-message')).toContainText('提问模型未开启图片输入');
    await expect(page.getByTestId('screenshot-overlay')).toHaveCount(0);
    await page.locator('.capture-trigger').hover();
    await expect(page.getByRole('tooltip')).toHaveText('提问模型未开启图片输入，无法附带截图');
  } finally {
    expect((await page.request.put('/api/settings', { data: { models: settings.models }, headers: origin })).ok()).toBe(true);
  }
});

test('a quote and screenshots share one card row: cards sit on the bottom edge and the row scrolls sideways when it cannot fit', async ({ page }) => {
  await uploadDocument(page, { name: '引用与截图.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Both') });
  await expect(page.getByTestId('document-preview')).toHaveAttribute('data-ready', 'true');

  const quoted = await quotePageText(page, 1, 30);
  const button = page.getByTestId('composer-capture');
  const chips = page.getByTestId('pending-quotes').getByTestId('screenshot-chip');
  const frames: [number, number][][] = [[[100, 80], [300, 200]], [[140, 260], [320, 360]]];
  for (const [index, [from, to]] of frames.entries()) {
    await button.click();
    await frame(page, [from[0], from[1]], [to[0], to[1]]);
    await page.keyboard.press('Enter');
    await expect(chips).toHaveCount(index + 1);
  }
  // 输入框上方的卡片行：不换行，放不下时横向滚动。
  const pending = page.getByTestId('pending-quotes');
  await expect(pending).toHaveCSS('flex-wrap', 'nowrap');
  await expect(pending).toHaveCSS('overflow-x', 'auto');

  const input = page.getByRole('textbox', { name: '你的问题' });
  await input.fill('两张截图和一段引用一起问');
  await input.press('Enter');
  await expect(page.locator('[data-testid="message"].assistant').first()).toHaveAttribute('data-status', 'completed');

  const row = page.locator('[data-testid="message"].user').first().locator('.attachment-row');
  await expect(row).toHaveCSS('flex-wrap', 'nowrap');
  await expect(row).toHaveCSS('overflow-x', 'auto');
  // 引用卡片与截图贴底对齐（引用卡片本身比截图矮）：直接量底边，不看具体的 CSS 关键字。
  const chip = row.getByTestId('quote-chip');
  await expect(chip.locator('.quote-chip-text')).toHaveText(`${[...quoted].slice(0, 20).join('')}…`);
  const shots = row.getByTestId('message-screenshot');
  await expect(shots).toHaveCount(2);
  const chipBox = (await chip.boundingBox())!;
  const shotBox = (await shots.first().boundingBox())!;
  expect(Math.abs((chipBox.y + chipBox.height) - (shotBox.y + shotBox.height))).toBeLessThanOrEqual(1);

  // 放不下：滚动条能一路带到最后的截图，右侧不再有被裁掉的卡片。
  const width = await row.evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }));
  expect(width.scroll).toBeGreaterThan(width.client);
  await row.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
  await expect.poll(() => row.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  const lastBox = (await shots.last().boundingBox())!;
  const rowBox = (await row.boundingBox())!;
  expect(lastBox.x + lastBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);
});

test('full-width editing retains all sent attachments, routes new quotes and screenshots, and restores each branch', async ({ page }) => {
  await uploadDocument(page, { name: '编辑附件.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Edit') });
  const input = page.getByRole('textbox', { name: '你的问题', exact: true });
  const users = page.locator('[data-testid="message"].user');
  const answers = page.locator('[data-testid="message"].assistant');
  const editor = page.getByTestId('message-editor');
  const capture = async (button: Locator, count: number, target: Locator) => {
    await button.click();
    await frame(page, [100, 80], [260, 180]);
    await page.getByTestId('screenshot-confirm').click();
    await expect(target.getByTestId('screenshot-chip')).toHaveCount(count);
  };
  const oldQuote = await quotePageText(page, 1, 24);
  await capture(page.getByTestId('composer-capture'), 1, page.getByTestId('pending-quotes'));
  await input.fill('比较这些内容');
  await input.press('Enter');
  await expect(answers.last()).toHaveAttribute('data-status', 'completed');
  const oldImage = await users.first().getByTestId('message-screenshot').locator('img').getAttribute('src');
  const copy = (await users.first().getByTestId('message-copy').boundingBox())!;
  const edit = (await users.first().getByTestId('message-edit').boundingBox())!;
  expect(copy.x).toBeLessThan(edit.x);
  const resize = page.getByTestId('chat-slot').getByRole('separator');
  for (let step = 0; step < 8; step += 1) await resize.press('ArrowRight');
  await input.fill('尚未发送的下一问');
  const fixed = (await page.getByTestId('focus-page-chip').boundingBox())!;
  const attachmentOrder = (row: Locator) => row.locator('.quote-chip, .shot').evaluateAll(cards => cards.map(card =>
    card.querySelector('img')?.getAttribute('src') ?? card.querySelector('.quote-chip-open')?.getAttribute('data-tooltip')));
  const sentOrder = await attachmentOrder(users.first().locator('.attachment-row'));
  await users.first().getByTestId('message-edit').click();
  await expect(editor.getByTestId('quote-chip')).toHaveCount(1);
  await expect(editor.getByTestId('screenshot-chip')).toHaveCount(1);
  const row = editor.locator('.editor-attachments');
  expect(await attachmentOrder(row)).toEqual(sentOrder);
  await expect(row).toHaveCSS('flex-wrap', 'nowrap');
  await expect(row).toHaveCSS('overflow-x', 'auto');
  const geometry = await row.evaluate(element => {
    const first = element.firstElementChild!.getBoundingClientRect();
    const last = element.lastElementChild!.getBoundingClientRect();
    return { scroll: element.scrollWidth, client: element.clientWidth, bottomDelta: Math.abs(first.bottom - last.bottom) };
  });
  expect(geometry.scroll).toBeGreaterThan(geometry.client);
  expect(geometry.bottomDelta).toBeLessThanOrEqual(1);
  await row.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  expect(await row.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  const rowBox = (await row.boundingBox())!;
  const lastBox = (await row.locator('.shot').last().boundingBox())!;
  expect(lastBox.x).toBeGreaterThanOrEqual(rowBox.x);
  expect(lastBox.x + lastBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);
  await row.evaluate(element => { element.scrollLeft = 0; });
  const firstBox = (await row.locator('.quote-chip').first().boundingBox())!;
  expect(Math.abs(firstBox.x - rowBox.x)).toBeLessThanOrEqual(1);
  await expect(editor.getByTestId('focus-page-chip')).toHaveCount(0);
  await expect(users.first().getByTestId('message-page')).toHaveText('第 1 页');
  await expect(input).toBeDisabled();
  const fixedEditing = (await page.getByTestId('focus-page-chip').boundingBox())!;
  expect(Math.abs(fixedEditing.y - fixed.y)).toBeLessThan(2);
  const widths = await editor.evaluate(element => ({ editor: element.getBoundingClientRect().width, row: element.closest('.msg')!.getBoundingClientRect().width }));
  expect(Math.abs(widths.editor - widths.row)).toBeLessThan(2);
  await editor.getByTestId('screenshot-chip').hover();
  await expect(editor.locator('.shot-remove')).toHaveCSS('opacity', '1');
  await editor.locator('.shot-remove').click();
  await editor.getByTestId('quote-chip').hover();
  await expect(editor.locator('.quote-chip-remove')).toHaveCSS('opacity', '1');
  await editor.locator('.quote-chip-remove').click();
  await capture(editor.getByTestId('composer-capture'), 1, editor);
  const cancelledImage = await editor.getByTestId('screenshot-chip').locator('img').getAttribute('src');
  await editor.getByTestId('message-edit-cancel').click();
  await expect(input).toHaveValue('尚未发送的下一问');
  await expect.poll(async () => (await page.request.get(cancelledImage!)).status()).toBe(404);
  expect((await page.request.get(oldImage!)).status()).toBe(200);
  await expect(users.first().getByTestId('quote-chip')).toHaveCount(1);
  await users.first().getByTestId('message-edit').click();
  await editor.locator('.quote-chip-remove').click();
  await editor.locator('.shot-remove').click();
  const newQuote = await quotePageText(page, 1, 40, editor);
  expect(newQuote).not.toBe(oldQuote);
  await expect(page.getByTestId('pending-quotes').getByTestId('quote-chip')).toHaveCount(0);
  await capture(editor.getByTestId('composer-capture'), 1, editor);
  const newImage = await editor.getByTestId('screenshot-chip').locator('img').getAttribute('src');
  expect(await attachmentOrder(row)).toEqual([newQuote, newImage]);
  await page.screenshot({ path: 'test-results/message-editor-attachments.png', fullPage: true });
  // Same question text: changing only quotes and images still creates a new branch.
  await editor.getByTestId('message-edit-send').click();
  await expect(editor).toHaveCount(0);
  await expect(answers.last()).toHaveAttribute('data-status', 'completed');
  await expect(page.getByTestId('message-branches')).toContainText('2/2');
  const trace = await provider(page);
  const prompt = JSON.stringify(trace.requests.at(-1)!.messages);
  expect(prompt).toContain(newQuote);
  await page.reload();
  await expect(users.first().getByTestId('message-screenshot').locator('img')).toHaveAttribute('src', newImage!);
  await users.first().locator('.quote-chip-open').hover();
  await expect(page.getByRole('tooltip')).toHaveText(newQuote);
  await page.getByRole('button', { name: '上一个分支', exact: true }).click();
  await expect(users.first().getByTestId('message-screenshot').locator('img')).toHaveAttribute('src', oldImage!);
  await users.first().locator('.quote-chip-open').hover();
  await expect(page.getByRole('tooltip')).toHaveText(oldQuote);
  expect((await page.request.get(newImage!)).status()).toBe(200);
});

test.describe('narrow English editor', () => {
  test.use({ locale: 'en-US', viewport: { width: 1024, height: 640 } });
  test('keeps screenshot and action buttons inside the editor at the minimum desktop width', async ({ page }) => {
    await uploadDocument(page, { name: 'Narrow.pdf', mimeType: 'application/pdf', buffer: await lesson(false, 'Narrow') });
    const input = page.locator('.composer textarea');
    await input.fill('Edit this question');
    await input.press('Enter');
    await expect(page.locator('[data-testid="message"].assistant').last()).toHaveAttribute('data-status', 'completed');
    await page.getByTestId('message-edit').click();
    const editor = page.getByTestId('message-editor');
    const bounds = (await editor.boundingBox())!;
    for (const button of await editor.locator('.editor-actions button').all()) {
      const box = (await button.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(bounds.x);
      expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    }
    await editor.getByTestId('composer-capture').click();
    await expect(page.getByTestId('screenshot-overlay')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('screenshot-overlay')).toHaveCount(0);
    await editor.getByTestId('message-edit-cancel').click();
    await expect(editor).toHaveCount(0);
    await expect(page.locator('[data-testid="message"].user')).toContainText('Edit this question');
  });
});
